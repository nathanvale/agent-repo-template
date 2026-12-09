import { constants } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import { noChange, readOnlyDefaults } from "../shared/command-words.ts";
import type { PathBoundary } from "../shared/programs.ts";
import {
  type FrontDoorState,
  missingStateHomeMessage,
  missingStateHomeRow,
  pendingStep,
  resolvedPathOf,
  stateHomeVariable,
} from "../shared/state-home.ts";
import { flakyTestsFile, misplacedFlakyTestsFile } from "./report.ts";
import {
  detectionConstraints,
  detectionFailureStations,
  detectionOptions,
  detectOrRefuse,
  flakyTestsReport,
  recordWords,
} from "./results.ts";
import { flakyTestsText, recordedAfter, testWords } from "./rules.ts";

const completed = "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.tests.flaky.record";
const effect = "flaky-tests.write";
const reasonRepair = `fix each named test's root cause and run ${recordWords} again; only if it cannot be fixed now, run ${recordWords} with the same --package or --all and --reason "why it flakes and who will fix it" to list it as known-flaky.`;
const writeNoFollow =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_NOFOLLOW;

const unresolvedRepair = `Repair: run bun run pending to see the operation id, then check ${flakyTestsFile} by hand. It stays blocked until a qualified close exists.`;
const unavailableRepair = `Repair: check that the state folder (${stateHomeVariable}) is a writable folder, then run tests flaky record again.`;
const heldRepair =
  "Repair: wait for the other tests flaky record to end, then run it again.";

function handoff(reason: string) {
  return {
    handoff: { owner: "human", reason, inspect: [pendingStep] },
  } as const;
}

function refusal(kind: string) {
  if (kind === "held-lock")
    return {
      causeCode: "DOMAIN_FLAKY_TESTS_HELD",
      repair: heldRepair,
    } as const;
  if (kind === "unresolved-case")
    return {
      causeCode: "DOMAIN_FLAKY_TESTS_UNRESOLVED",
      repair: unresolvedRepair,
    } as const;
  return {
    causeCode: "DOMAIN_FLAKY_TESTS_UNAVAILABLE",
    repair: unavailableRepair,
  } as const;
}

const reasonOption = {
  name: "--reason",
  aliases: [],
  summary:
    "Why each new flaky test cannot be fixed now; required to add a test to the flaky-tests file.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 500,
    choices: null,
    pattern: null,
  },
} as const;

type WriteOutcome = Awaited<ReturnType<FrontDoorState["transaction"]>>;

function outcomeToResult<Result>(
  outcome: WriteOutcome,
  fresh: readonly string[],
  removed: readonly string[],
  report: ReturnType<typeof flakyTestsReport>,
  finish: {
    readonly refused: (
      causeCode:
        | "DOMAIN_FLAKY_TESTS_HELD"
        | "DOMAIN_FLAKY_TESTS_UNRESOLVED"
        | "DOMAIN_FLAKY_TESTS_UNAVAILABLE",
      message: string,
    ) => Result;
    readonly unconfirmed: (
      message: string,
      transaction: Extract<WriteOutcome, { readonly kind: "ran" }>["proof"],
    ) => Result;
    readonly done: (
      message: string,
      data: ReturnType<typeof flakyTestsReport> & {
        readonly added: readonly string[];
        readonly removed: readonly string[];
      },
      transaction: Extract<WriteOutcome, { readonly kind: "ran" }>["proof"],
    ) => Result;
  },
): Result {
  if (outcome.kind !== "ran") {
    const refused = refusal(outcome.kind);
    return finish.refused(
      refused.causeCode,
      `Nothing was written: ${outcome.kind}. ${refused.repair}`,
    );
  }
  if (outcome.proof.transactionState === "unchanged")
    return finish.refused(
      "DOMAIN_FLAKY_TESTS_UNAVAILABLE",
      `Nothing was written. ${unavailableRepair}`,
    );
  if (outcome.proof.transactionState !== "completed")
    return finish.unconfirmed(
      `${flakyTestsFile} did not read back as written. ${unresolvedRepair}`,
      outcome.proof,
    );
  return finish.done(
    `Wrote ${flakyTestsFile}: ${String(fresh.length)} added, ${String(removed.length)} removed.`,
    { ...report, added: fresh, removed },
    outcome.proof,
  );
}

export function flakyTestsRecordCommand(
  state: FrontDoorState,
  home: string | undefined,
  parsePath: PathBoundary,
) {
  return changing({
    identity,
    route: ["tests", "flaky", "record"],
    summary: `Rerun the tests like tests flaky, then rewrite ${flakyTestsFile}: drop tests that stopped flaking, and add new flaky tests only with --reason.`,
    input: {
      arguments: [],
      options: [...detectionOptions, reasonOption],
      constraints: detectionConstraints,
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { programs: true },
    effectClass: "repository-local",
    effects: [effect],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_FLAKY_TESTS_HELD",
    unresolvedCaseCause: "DOMAIN_FLAKY_TESTS_UNRESOLVED",
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: completed,
        trigger: `${flakyTestsFile} reads back with healed tests dropped and acknowledged new ones added.`,
        guidance: {
          next: {
            kind: "instruction",
            text: `Commit ${flakyTestsFile} in a reviewed pull request.`,
          },
        },
        repairAction: null,
        independentObservable: `${flakyTestsFile} reads back as written.`,
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_FLAKY_TESTS_REASON_MISSING",
        trigger: "A new test flaked and no --reason acknowledges it.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Fix the named tests, or run tests flaky record again with --reason.",
          },
        },
        repairAction: reasonRepair,
        independentObservable:
          "The reruns found an unlisted flaky test and --reason is absent.",
      }),
      ...detectionFailureStations(identity),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_FLAKY_TESTS_UNCONFIRMED",
        trigger: `The rewritten ${flakyTestsFile} did not read back as written.`,
        guidance: handoff(`The ${flakyTestsFile} rewrite is not confirmed.`),
        repairAction: unresolvedRepair,
        independentObservable: `The ${effect} read-back returned false.`,
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_FLAKY_TESTS_HELD",
        trigger: `Another tests flaky record is rewriting ${flakyTestsFile}.`,
        guidance: handoff("Another tests flaky record is running."),
        repairAction: heldRepair,
        independentObservable: "The state add-on refused with held-lock.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_FLAKY_TESTS_UNRESOLVED",
        trigger: `An earlier tests flaky record of ${flakyTestsFile} never finished.`,
        guidance: handoff("An earlier tests flaky record never finished."),
        repairAction: unresolvedRepair,
        independentObservable: "The state add-on refused with unresolved-case.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_FLAKY_TESTS_UNAVAILABLE",
        trigger: "The state folder cannot take a change.",
        guidance: handoff("The state folder cannot take a change."),
        repairAction: unavailableRepair,
        independentObservable: "The state add-on refused the transaction.",
      }),
      missingStateHomeRow(identity),
    ],
    run: async (input, context) => {
      if (home === undefined)
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_STATE_HOME_UNSET" },
          { message: missingStateHomeMessage, data: null, effects: noChange },
        );
      const found = await detectOrRefuse(
        context.programs,
        parsePath,
        input,
        (failure) =>
          context.result(
            { commandIdentity: identity, causeCode: failure.causeCode },
            failure.facts,
          ),
      );
      if (!found.ok) return found.refusal;
      const { detection } = found;
      const fresh = detection.change.fresh.map(testWords);
      const report = flakyTestsReport(detection);
      const reason = input["--reason"];
      if (fresh.length > 0 && reason === undefined)
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_FLAKY_TESTS_REASON_MISSING",
          },
          {
            message: `Nothing was written: ${String(fresh.length)} new flaky test${fresh.length === 1 ? "" : "s"} (${fresh.join("; ")}) and no --reason. Repair: for ${fresh.join("; ")}, ${reasonRepair}`,
            data: report,
            effects: noChange,
          },
        );
      const root = detection.root;
      const path = join(root, flakyTestsFile);
      const misplaced = misplacedFlakyTestsFile(root, path);
      if (misplaced !== null)
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_FLAKY_TESTS_FILE_UNREADABLE",
          },
          {
            message: `Nothing was written: ${flakyTestsFile} ${misplaced}. Repair: replace ${flakyTestsFile} with a regular file inside this checkout, then run the command again.`,
            data: null,
            effects: noChange,
          },
        );
      const text = flakyTestsText(
        recordedAfter(detection.recorded, detection.change, reason ?? ""),
      );
      const removed = detection.change.healed.map(testWords);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: {
            resources: [
              { resource: "flaky-tests-file", key: resolvedPathOf(path) },
            ],
          },
          facts: { root, added: fresh, removed },
        },
        async (transaction) => {
          await transaction.record(
            effect,
            async () => {
              await mkdir(dirname(path), { recursive: true });
              await writeFile(path, text, { flag: writeNoFollow });
            },
            async () => (await readFile(path, "utf8")) === text,
          );
        },
      );
      return outcomeToResult(outcome, fresh, removed, report, {
        refused: (causeCode, message) =>
          context.result(
            { commandIdentity: identity, causeCode },
            { message, data: null, effects: noChange },
          ),
        unconfirmed: (message, transaction) =>
          context.result(
            {
              commandIdentity: identity,
              causeCode: "DOMAIN_FLAKY_TESTS_UNCONFIRMED",
            },
            { message, data: null, transaction },
          ),
        done: (message, data, transaction) =>
          context.result(
            { commandIdentity: identity, causeCode: completed },
            { message, data, transaction },
          ),
      });
    },
  });
}
