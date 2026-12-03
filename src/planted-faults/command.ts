import { constants } from "node:os";
import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import { checkoutRoot } from "../programs.ts";
import { quoted } from "./patch.ts";
import {
  addPlantedFault,
  faultsTouchedSince,
  gitOrThrow,
  readRecords,
  runReplay,
  StoppedBySignal,
} from "./replay.ts";

const recordsPath = "tests/planted-faults/fault-records.json";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const replayIdentity = "bun-typescript-template.fault-replay.run";
const addIdentity = "bun-typescript-template.planted-fault.add";

const idValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

function idArgument<Name extends string>(name: Name) {
  return {
    name,
    summary: "Planted fault id from tests/planted-faults/fault-records.json.",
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

const addRepairs = {
  DOMAIN_PLANTED_FAULT_UNCHANGED:
    "pass a source path that the fix commit actually changes.",
  DOMAIN_PLANTED_FAULT_DUPLICATE:
    "plant the fault again by hand to update its patch, or add a new record under another id.",
  DOMAIN_PLANTED_FAULT_INVALID:
    "pass a valid commit sha, source path, existing test file and title, then run planted-fault add again.",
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

function addStation(
  causeCode: keyof typeof addRepairs,
  trigger: string,
  observable: string,
) {
  const repair: string = addRepairs[causeCode];
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: addIdentity,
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
        idArgument("third-id"),
      ],
      options: [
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
      constraints: [{ kind: "exclusive", members: ["id", "--changed-since"] }],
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
      const ids = [input.id, input["second-id"], input["third-id"]].flatMap(
        (value) => (value === undefined ? [] : [value]),
      );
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
        if (outcome.kind === "unknown")
          return context.result(
            {
              commandIdentity: replayIdentity,
              causeCode: "DOMAIN_FAULT_REPLAY_UNKNOWN_ID",
            },
            {
              message: `No fault record ${outcome.unknown.join(", ")} in ${recordsPath}. Repair: pass an id that file lists.`,
              data: null,
              effects: noChange,
            },
          );
        if (outcome.kind === "empty")
          return context.result(
            {
              commandIdentity: replayIdentity,
              causeCode: "DOMAIN_FAULT_REPLAY_EMPTY",
            },
            {
              message: `${recordsPath} has no fault record, so this gate checks nothing. Repair: add one with bun run planted-fault:add, or remove the fault-replay gate.`,
              data: null,
              effects: noChange,
            },
          );
        const data = {
          killed: outcome.killed,
          total: outcome.total,
          verdicts: outcome.verdicts.map((entry) => ({ ...entry })),
        };
        return context.result(
          {
            commandIdentity: replayIdentity,
            causeCode: outcome.passed
              ? succeeded
              : "DOMAIN_FAULT_REPLAY_FAILED",
          },
          { message: outcome.output.trimEnd(), data, effects: noChange },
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

export function plantedFaultAddCommand() {
  return command({
    identity: addIdentity,
    route: ["planted-fault", "add"],
    summary:
      "Record a new planted fault patch and entry in tests/planted-faults/fault-records.json from a fix commit.",
    input: {
      arguments: [
        {
          name: "sha",
          summary: "Git commit sha of the fix.",
          required: true,
          value: idValue,
        },
        {
          name: "source-path",
          summary:
            "Repository-relative path of the source file changed by the fix.",
          required: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 4096,
            choices: null,
            pattern: null,
          },
        },
        {
          name: "test-file",
          summary:
            "Repository-relative path of the test file that kills the fault.",
          required: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 4096,
            choices: null,
            pattern: null,
          },
        },
        {
          name: "title",
          summary:
            "bun test -t pattern selecting the test that kills the fault.",
          required: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 1024,
            choices: null,
            pattern: null,
          },
        },
      ],
      options: [rootOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: succeeded,
        trigger:
          "The reverse patch was written and recorded in fault-records.json.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "The patch file exists and fault-records.json holds the new entry.",
      }),
      addStation(
        "DOMAIN_PLANTED_FAULT_UNCHANGED",
        "The fix commit does not change the named source path.",
        "git diff <sha> <sha>^ -- <source-path> is empty.",
      ),
      addStation(
        "DOMAIN_PLANTED_FAULT_DUPLICATE",
        "fault-records.json already lists a fault with the same id.",
        "An entry with <short-sha>-<basename> already exists in fault-records.json.",
      ),
      addStation(
        "DOMAIN_PLANTED_FAULT_INVALID",
        "The commit, test file, or existing fault-records.json is invalid.",
        "git rev-parse failed, test-file does not exist, or fault-records.json could not be parsed.",
      ),
    ],
    run: (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      try {
        const outcome = addPlantedFault(
          root,
          input.sha,
          input["source-path"],
          input["test-file"],
          input.title,
        );
        if (outcome.kind === "unchanged")
          return context.result(
            {
              commandIdentity: addIdentity,
              causeCode: "DOMAIN_PLANTED_FAULT_UNCHANGED",
            },
            {
              message: `${outcome.short} does not change ${outcome.sourcePath}. Repair: pass a path that git diff --name-only ${outcome.short}^ ${outcome.short} lists.`,
              data: null,
              effects: noChange,
            },
          );
        if (outcome.kind === "duplicate")
          return context.result(
            {
              commandIdentity: addIdentity,
              causeCode: "DOMAIN_PLANTED_FAULT_DUPLICATE",
            },
            {
              message: `${recordsPath} already lists ${outcome.id}. Repair: plant it again by hand, run git diff -- ${quoted(outcome.sourcePath)} > ${quoted(outcome.patch)}, then undo the planted edit; or add the new record by hand under another id.`,
              data: null,
              effects: noChange,
            },
          );
        return context.result(
          { commandIdentity: addIdentity, causeCode: succeeded },
          {
            message: `Added ${outcome.fault.id}. Replay it: bun run fault-replay ${outcome.fault.id}`,
            data: { ...outcome.fault },
            effects: noChange,
          },
        );
      } catch (error) {
        return context.result(
          {
            commandIdentity: addIdentity,
            causeCode: "DOMAIN_PLANTED_FAULT_INVALID",
          },
          {
            message: errorMessage(
              error,
              addRepairs.DOMAIN_PLANTED_FAULT_INVALID,
            ),
            data: null,
            effects: noChange,
          },
        );
      }
    },
  });
}
