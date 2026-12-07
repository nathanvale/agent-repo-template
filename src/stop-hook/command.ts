import { resolve } from "node:path";
import type { commonCauses, ProgramsCapability } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import type { PathBoundary } from "../programs.ts";
import { checkoutRoot } from "../programs.ts";
import {
  type FrontDoorState,
  pendingStep,
  resolvedPathOf,
  missingStateHomeMessage,
  missingStateHomeRow,
  stateHomeVariable,
} from "../state-home.ts";
import { boundedMessage, failureWords } from "../turbo/rules.ts";
import { runTurboTasks } from "../turbo/turbo.ts";
import {
  confirmStopHookBlockedAttempts as blockedAttemptsConfirmed,
  readStopHookBlockedAttempts as blockedAttemptsSoFar,
  resolveStopHookAttemptsFile as attemptsFile,
  saveStopHookBlockedAttempts as writeBlockedAttempts,
  stopHookAttemptLimit as blockedAttemptLimit,
} from "./stop-hook.ts";

const completed = "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.stop-hook";
const hookTasks = ["build", "test", "--affected"] as const;
export const stopHookTaskMilliseconds = 29 * 60 * 1_000;
const limit = String(blockedAttemptLimit);
const fixRepair = `fix each failed task (its log file is named above), run bun run tasks build test --affected until it passes, then stop again. After ${limit} blocked stops in a row the Stop hook steps aside once.`;
const missingProgramRepair = `run bun install --frozen-lockfile (or ensure env is on PATH), then stop again. After ${limit} blocked stops in a row the Stop hook steps aside once.`;
const pendingRepair =
  "run bun run pending to see the unfinished change and its operation id";
const unconfirmedRepair = `Repair: ${pendingRepair}, check the Stop hook's blocked-stop count by hand, then stop again; the next Stop hook for that checkout clears the case.`;
const unresolvedRepair = `Repair: ${pendingRepair}, and check that change by hand. The Stop hook for that checkout stays blocked until that case is closed.`;
const heldRepair = `Repair: ${pendingRepair}, wait for the other Stop hook to end, then stop again.`;
const unavailableRepair = `Repair: check that the state folder the message names (${stateHomeVariable}) is a writable folder (bun run pending lists what it holds), then stop again.`;

type HookLook =
  | { readonly passed: true; readonly words: string }
  | {
      readonly passed: false;
      readonly causeCode:
        | "DOMAIN_STOP_HOOK_BLOCKED"
        | "DOMAIN_STOP_HOOK_PROGRAM_MISSING";
      readonly words: string;
      readonly output: string;
      readonly repair: string;
    };

async function lookAtTasks(
  programs: ProgramsCapability,
  parsePath: PathBoundary,
  root: string,
  taskMilliseconds: number,
): Promise<HookLook> {
  const ran = await runTurboTasks(
    programs,
    parsePath,
    root,
    hookTasks,
    taskMilliseconds,
  );
  if (ran.kind === "passed")
    return { passed: true, words: "turbo run build test --affected passed" };
  if (ran.kind === "missing")
    return {
      passed: false,
      causeCode: "DOMAIN_STOP_HOOK_PROGRAM_MISSING",
      words: `turbo cannot run (${ran.detail})`,
      output: "",
      repair:
        ran.program === "turbo"
          ? `run bun install --frozen-lockfile, then stop again. After ${limit} blocked stops in a row the Stop hook steps aside once.`
          : `install the env program on PATH, then stop again. After ${limit} blocked stops in a row the Stop hook steps aside once.`,
    };
  return {
    passed: false,
    causeCode: "DOMAIN_STOP_HOOK_BLOCKED",
    words: failureWords(ran.failed, ran.note),
    output: ran.output,
    repair: fixRepair,
  };
}

function handoff(reason: string) {
  return {
    handoff: { owner: "human", reason, inspect: [pendingStep] },
  } as const;
}

const stopHookStations = [
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: completed,
    trigger:
      "turbo run build test --affected passed; the blocked count is now 0.",
    guidance: { next: { kind: "done" } },
    repairAction: null,
    independentObservable: "The attempt file holds blockedAttempts 0.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "SUCCESS_STOP_HOOK_STEPPED_ASIDE",
    trigger: `The tasks still fail after ${limit} blocked stops in a row, so the Stop hook lets this stop through and resets the count.`,
    guidance: {
      next: {
        kind: "instruction",
        text: "Tell the person which tasks still fail; the Stop hook blocks again on the next failing stop.",
      },
    },
    repairAction: null,
    independentObservable:
      "The attempt file held the limit and now holds blockedAttempts 0.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_STOP_HOOK_BLOCKED",
    trigger:
      "turbo run build test --affected failed, and the blocked count is below the limit.",
    guidance: {
      handoff: {
        owner: "operator",
        reason: "Affected build or test tasks fail.",
        inspect: [
          {
            kind: "instruction",
            text: "Fix each failed task the message names, then stop again.",
          },
        ],
      },
    },
    repairAction: `Repair: ${fixRepair}`,
    independentObservable: "The attempt file's blockedAttempts went up by one.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_STOP_HOOK_PROGRAM_MISSING",
    trigger:
      "The repository's turbo binary or the env program is missing, and the blocked count is below the limit.",
    guidance: {
      handoff: {
        owner: "operator",
        reason: "Required program (turbo or env) is missing.",
        inspect: [
          {
            kind: "instruction",
            text: "Run bun install --frozen-lockfile (or ensure env is on PATH), then stop again.",
          },
        ],
      },
    },
    repairAction: `Repair: ${missingProgramRepair}`,
    independentObservable:
      "The attempt file's blockedAttempts went up by one while turbo or env was missing.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_STOP_HOOK_UNCONFIRMED",
    trigger: "The attempt count could not be read back after writing it.",
    guidance: handoff("The Stop hook's attempt count is not confirmed."),
    repairAction: unconfirmedRepair,
    independentObservable: "The stop-hook.attempts read-back returned false.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_STOP_HOOK_HELD",
    trigger: "Another Stop hook for this checkout is writing its count.",
    guidance: handoff("Another Stop hook for this checkout is running."),
    repairAction: heldRepair,
    independentObservable: "The state add-on refused with held-lock.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_STOP_HOOK_UNRESOLVED",
    trigger:
      "Another command left an unfinished change to this checkout, which the Stop hook cannot supersede.",
    guidance: handoff(
      "Another command left an unfinished change to this checkout.",
    ),
    repairAction: unresolvedRepair,
    independentObservable: "The state add-on refused with unresolved-case.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_STOP_HOOK_UNAVAILABLE",
    trigger: "The state folder cannot take a change.",
    guidance: handoff("The state folder cannot take a change."),
    repairAction: unavailableRepair,
    independentObservable: "The state add-on refused the transaction.",
  }),
  missingStateHomeRow(identity),
] as const;

function refusalCause(kind: string) {
  if (kind === "held-lock") return "DOMAIN_STOP_HOOK_HELD" as const;
  if (kind === "unresolved-case") return "DOMAIN_STOP_HOOK_UNRESOLVED" as const;
  return "DOMAIN_STOP_HOOK_UNAVAILABLE" as const;
}

function refusalRepair(kind: string): string {
  if (kind === "held-lock") return heldRepair;
  if (kind === "unresolved-case") return unresolvedRepair;
  return unavailableRepair;
}

export function stopHookCommand(
  state: FrontDoorState,
  home: string | undefined,
  parsePath: PathBoundary,
  options: {
    readonly confirmAttempts?: typeof blockedAttemptsConfirmed;
    readonly taskMilliseconds?: number;
  } = {},
) {
  const confirmAttempts = options.confirmAttempts ?? blockedAttemptsConfirmed;
  const taskMilliseconds = options.taskMilliseconds ?? stopHookTaskMilliseconds;
  return changing({
    identity,
    route: ["stop-hook"],
    summary:
      "Claude Code Stop hook: block a stop while turbo run build test --affected fails, stepping aside after three blocked stops in a row.",
    input: {
      arguments: [],
      options: [rootOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { programs: true },
    effectClass: "repository-local",
    effects: ["stop-hook.attempts"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_STOP_HOOK_HELD",
    unresolvedCaseCause: "DOMAIN_STOP_HOOK_UNRESOLVED",
    stations: stopHookStations,
    run: async (input, context) => {
      if (home === undefined)
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_STATE_HOME_UNSET",
          },
          { message: missingStateHomeMessage, data: null, effects: noChange },
        );
      const root = resolvedPathOf(resolve(input["--root"] ?? checkoutRoot));
      const looked = await lookAtTasks(
        context.programs,
        parsePath,
        root,
        taskMilliseconds,
      );
      const file = attemptsFile(home, root);
      let steppingAside = false;
      let after = 0;
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "checkout", key: root }] },
          facts: { root, passed: looked.passed },
          supersedeUnresolved: true,
        },
        async (transaction) => {
          const before = blockedAttemptsSoFar(file);
          steppingAside = !looked.passed && before >= blockedAttemptLimit;
          after = looked.passed || steppingAside ? 0 : before + 1;
          await transaction.record(
            "stop-hook.attempts",
            () => writeBlockedAttempts(file, root, after),
            () => confirmAttempts(file, root, after),
          );
        },
      );
      if (outcome.kind !== "ran")
        return context.result(
          { commandIdentity: identity, causeCode: refusalCause(outcome.kind) },
          {
            message: `The Stop hook did not record this stop for ${root}: ${outcome.kind}. ${refusalRepair(outcome.kind)}`,
            data: null,
            effects: noChange,
          },
        );
      if (outcome.proof.transactionState === "unchanged")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_STOP_HOOK_UNAVAILABLE",
          },
          {
            message: `The Stop hook did not record this stop for ${root}. ${unavailableRepair}`,
            data: null,
            effects: noChange,
          },
        );
      if (outcome.proof.transactionState !== "completed")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_STOP_HOOK_UNCONFIRMED",
          },
          {
            message: `The Stop hook wrote ${file} and could not read the count back. ${unconfirmedRepair}`,
            data: null,
            transaction: outcome.proof,
          },
        );
      if (looked.passed)
        return context.result(
          { commandIdentity: identity, causeCode: completed },
          {
            message: `Stop hook passed: ${looked.words}.`,
            data: { root, blockedAttempts: 0 },
            transaction: outcome.proof,
          },
        );
      if (steppingAside)
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_STOP_HOOK_STEPPED_ASIDE",
          },
          {
            message: `Stop hook stepped aside after ${limit} blocked stops in a row; still failing: ${looked.words}. The count is back to 0.`,
            data: { root, blockedAttempts: 0, steppedAside: true },
            transaction: outcome.proof,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: looked.causeCode },
        {
          message: boundedMessage(
            `Stop blocked (attempt ${String(after)} of ${limit}), failed: ${looked.words}`,
            looked.output,
            looked.repair,
          ),
          data: null,
          transaction: outcome.proof,
        },
      );
    },
  });
}
