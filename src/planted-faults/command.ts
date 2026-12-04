import { constants } from "node:os";
import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import { checkoutRoot } from "../programs.ts";
import { faultsTouchedSince } from "./changes.ts";
import { gitOrThrow } from "./git.ts";
import { readRecords } from "./records.ts";
import { type ReplayOutcome, runReplay, StoppedBySignal } from "./replay.ts";

const recordsPath = "tests/planted-faults/fault-records.json";
const succeeded =
  "SUCCESS_UNCHANGED" as const satisfies keyof typeof commonCauses;
const usageInvalid =
  "USAGE_INVALID_INVOCATION" as const satisfies keyof typeof commonCauses;
const replayIdentity = "bun-typescript-template.fault-replay.run";
const usageRepair =
  "pass up to three positional ids, or repeat --id for more (for example: bun run fault-replay --id a --id b --id c --id d). Run bun run fault-replay --help to see every option.";

const idValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

function idArgument<Name extends string>(
  name: Name,
  summary = "Planted fault id from tests/planted-faults/fault-records.json.",
) {
  return {
    name,
    summary,
    required: false,
    value: idValue,
  } as const;
}

const replayRepairs = {
  DOMAIN_FAULT_REPLAY_UNKNOWN_ID:
    "pass an id that tests/planted-faults/fault-records.json lists.",
  DOMAIN_FAULT_REPLAY_EMPTY:
    "add a fault record with bun run planted-fault:add, or remove the fault-replay gate.",
  DOMAIN_FAULT_REPLAY_FAILED:
    "follow each SURVIVED, STALE, BROKEN or TIMEOUT Repair line above, then run bun run fault-replay again.",
  DOMAIN_FAULT_REPLAY_INVALID:
    "fix the fault record, patch file, base commit or environment setting the message names, then run bun run fault-replay again.",
} as const;

function replayStation(
  causeCode: keyof typeof replayRepairs,
  trigger: string,
  observable: string,
) {
  const repair: string = replayRepairs[causeCode];
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: replayIdentity,
    causeCode,
    trigger,
    guidance: { next: { kind: "instruction", text: repair } },
    repairAction: `Repair: ${repair}`,
    independentObservable: observable,
  });
}

function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.includes("Repair:") ? raw : `${raw} Repair: ${fallback}`;
}

function selectFaultIds(
  root: string,
  ids: readonly string[],
  changedSince: string | undefined,
):
  | { readonly kind: "none"; readonly short: string }
  | { readonly kind: "ids"; readonly ids: readonly string[] } {
  if (changedSince === undefined) return { kind: "ids", ids };
  if (readRecords(root).length === 0) return { kind: "ids", ids: [] };
  const touched = faultsTouchedSince(root, changedSince);
  if (touched.length > 0) return { kind: "ids", ids: touched };
  return {
    kind: "none",
    short: gitOrThrow(root, ["rev-parse", "--short", changedSince]).trim(),
  };
}

function replayOutcomeFacts(outcome: ReplayOutcome) {
  if (outcome.kind === "unknown")
    return {
      causeCode: "DOMAIN_FAULT_REPLAY_UNKNOWN_ID" as const,
      message: `No fault record ${outcome.unknown.join(", ")} in ${recordsPath}. Repair: pass an id that file lists.`,
      data: null,
    };
  if (outcome.kind === "empty")
    return {
      causeCode: "DOMAIN_FAULT_REPLAY_EMPTY" as const,
      message: `${recordsPath} has no fault record, so this gate checks nothing. Repair: add one with bun run planted-fault:add, or remove the fault-replay gate.`,
      data: null,
    };
  if (outcome.kind === "aborted") {
    const failure = errorMessage(
      outcome.error,
      replayRepairs.DOMAIN_FAULT_REPLAY_INVALID,
    );
    const prior = outcome.output.trimEnd();
    return {
      causeCode: "DOMAIN_FAULT_REPLAY_INVALID" as const,
      message: prior === "" ? failure : `${prior}\n${failure}`,
      data: null,
    };
  }
  return {
    causeCode: outcome.passed
      ? succeeded
      : ("DOMAIN_FAULT_REPLAY_FAILED" as const),
    message: outcome.output.trimEnd(),
    data: {
      killed: outcome.killed,
      total: outcome.total,
      verdicts: outcome.verdicts.map((entry) => ({ ...entry })),
    },
  };
}

export function faultReplayRunCommand() {
  return command({
    identity: replayIdentity,
    route: ["fault-replay", "run"],
    summary:
      "Replay planted faults in detached worktrees and confirm that each fault's test kills it.",
    input: {
      arguments: [
        idArgument("id"),
        idArgument("second-id"),
        idArgument(
          "third-id",
          "Third positional planted fault id from tests/planted-faults/fault-records.json (use repeatable --id for more than three ids).",
        ),
      ],
      options: [
        {
          name: "--id",
          aliases: [],
          summary:
            "Planted fault id from tests/planted-faults/fault-records.json (repeatable for any number of ids).",
          required: false,
          repeatable: true,
          value: idValue,
        },
        {
          name: "--changed-since",
          aliases: [],
          summary:
            "Replay only planted faults whose records, patches, tests or patched files changed since this commit.",
          required: false,
          repeatable: false,
          value: idValue,
        },
        rootOption,
      ],
      constraints: [
        { kind: "exclusive", members: ["id", "--changed-since"] },
        { kind: "exclusive", members: ["--id", "--changed-since"] },
      ],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: replayIdentity,
        causeCode: succeeded,
        trigger:
          "Every selected planted fault was KILLED, or no fault was touched since --changed-since.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable: "Every replayed fault produced verdict KILLED.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: replayIdentity,
        causeCode: usageInvalid,
        trigger:
          "The invocation used an undeclared option, conflicting flags, or more than three positional fault ids.",
        guidance: { next: { kind: "instruction", text: usageRepair } },
        repairAction: `Repair: ${usageRepair}`,
        independentObservable:
          "The kernel refused the fault-replay run invocation with exit 2.",
      }),
      replayStation(
        "DOMAIN_FAULT_REPLAY_UNKNOWN_ID",
        "At least one requested id is not in fault-records.json.",
        "The id argument does not match any entry in tests/planted-faults/fault-records.json.",
      ),
      replayStation(
        "DOMAIN_FAULT_REPLAY_EMPTY",
        "fault-records.json has no fault record.",
        "tests/planted-faults/fault-records.json is missing or empty.",
      ),
      replayStation(
        "DOMAIN_FAULT_REPLAY_FAILED",
        "At least one planted fault was SURVIVED, STALE, BROKEN or TIMEOUT.",
        "At least one replayed fault produced a verdict other than KILLED.",
      ),
      replayStation(
        "DOMAIN_FAULT_REPLAY_INVALID",
        "fault-records.json, a patch file, --changed-since base, or FAULT_REPLAY_STEP_SECONDS is invalid.",
        "Reading records, resolving the base commit, or running git failed.",
      ),
    ],
    run: async (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const ids = [
        input.id,
        input["second-id"],
        input["third-id"],
        ...(input["--id"] ?? []),
      ].flatMap((value) => (value === undefined ? [] : [value]));
      try {
        const selection = selectFaultIds(root, ids, input["--changed-since"]);
        if (selection.kind === "none")
          return context.result(
            { commandIdentity: replayIdentity, causeCode: succeeded },
            {
              message: `No planted fault patches a file changed since ${selection.short}, so there is nothing to replay.`,
              data: { killed: 0, total: 0, verdicts: [] },
              effects: noChange,
            },
          );
        const outcome = await runReplay(root, selection.ids, process.env);
        const { causeCode, message, data } = replayOutcomeFacts(outcome);
        return context.result(
          { commandIdentity: replayIdentity, causeCode },
          { message, data, effects: noChange },
        );
      } catch (error) {
        if (error instanceof StoppedBySignal) {
          process.stderr.write(`${error.message}\n`);
          process.exit(128 + constants.signals[error.signal]);
        }
        return context.result(
          {
            commandIdentity: replayIdentity,
            causeCode: "DOMAIN_FAULT_REPLAY_INVALID",
          },
          {
            message: errorMessage(
              error,
              replayRepairs.DOMAIN_FAULT_REPLAY_INVALID,
            ),
            data: null,
            effects: noChange,
          },
        );
      }
    },
  });
}
