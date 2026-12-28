import type { commonCauses } from "agent-cli-kernel";
import { changing, command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import {
  type FrontDoorState,
  missingStateHomeMessage,
  missingStateHomeRow,
  pendingStep,
} from "../shared/state-home.ts";
import {
  addHeldRepair,
  addInvalidRepair,
  addPartialRepair,
  addUnavailableRepair,
  addUnconfirmedRepair,
  addUnresolvedRepair,
  executePlantedFaultAdd,
  formatPlantedFaultError,
  plantedFaultRecordsDir,
  replayInvalidRepair,
  replayOutcomeFacts,
  resolvePlantedFaultRoot,
  runPlantedFaultReplay,
  selectFaultIds,
  stoppedBySignalExit,
} from "./planted-faults.ts";

const succeeded =
  "SUCCESS_UNCHANGED" as const satisfies keyof typeof commonCauses;
const completed =
  "SUCCESS_COMPLETED" as const satisfies keyof typeof commonCauses;
const usageInvalid =
  "USAGE_INVALID_INVOCATION" as const satisfies keyof typeof commonCauses;
const replayIdentity = "bun-typescript-template.fault-replay.run";
const addIdentity = "bun-typescript-template.planted-fault.add";
const usageRepair =
  "pass up to three positional ids, or repeat --id for more (for example: bun run fault-replay --id a --id b --id c --id d), or pass --shard with an index and a count on its own (for example: bun run fault-replay --shard 1/4). Run bun run fault-replay --help to see every option.";

const idValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

function idArgument<Name extends string>(
  name: Name,
  summary = `Planted fault id from ${plantedFaultRecordsDir}.`,
) {
  return { name, summary, required: false, value: idValue } as const;
}

const replayRepairs = {
  DOMAIN_FAULT_REPLAY_UNKNOWN_ID:
    "pass an id that tests/planted-faults/fault-records lists.",
  DOMAIN_FAULT_REPLAY_EMPTY:
    "add a fault record with bun run planted-fault:add, or remove the fault-replay gate.",
  DOMAIN_FAULT_REPLAY_FAILED:
    "follow each SURVIVED, STALE, BROKEN or TIMEOUT Repair line above, then run bun run fault-replay again.",
  DOMAIN_FAULT_REPLAY_INVALID: replayInvalidRepair,
} as const;

function replayStation(
  causeCode: keyof typeof replayRepairs,
  trigger: string,
  observable: string,
) {
  const repairAction = `Repair: ${replayRepairs[causeCode]}`;
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: replayIdentity,
    causeCode,
    trigger,
    guidance: { next: { kind: "instruction", text: repairAction } },
    repairAction,
    independentObservable: observable,
  });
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
          `Third positional planted fault id from ${plantedFaultRecordsDir} (use repeatable --id for more than three ids).`,
        ),
      ],
      options: [
        {
          name: "--id",
          aliases: [],
          summary: `Planted fault id from ${plantedFaultRecordsDir} (repeatable for any number of ids).`,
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
        {
          name: "--shard",
          aliases: [],
          summary:
            "Replay one part of every planted fault, as <index>/<count>; the shards 1/N to N/N together hold each fault exactly once.",
          required: false,
          repeatable: false,
          value: { ...idValue, pattern: "^[0-9]{1,4}/[0-9]{1,4}$" },
        },
        {
          name: "--fresh",
          aliases: [],
          summary:
            "Replay every selected planted fault even when the Fault result store remembers it KILLED, and rewrite its entries.",
          required: false,
          repeatable: false,
          value: null,
        },
        rootOption,
      ],
      constraints: [
        { kind: "exclusive", members: ["id", "--changed-since"] },
        { kind: "exclusive", members: ["--id", "--changed-since"] },
        { kind: "exclusive", members: ["id", "--shard"] },
        { kind: "exclusive", members: ["--id", "--shard"] },
        { kind: "exclusive", members: ["--changed-since", "--shard"] },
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
          "Every selected planted fault was KILLED or remembered KILLED, or no fault was touched since --changed-since.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "Every selected fault produced verdict KILLED in this replay, or was remembered KILLED from an earlier replay of the same Fault key.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: replayIdentity,
        causeCode: usageInvalid,
        trigger:
          "The invocation used an undeclared option, conflicting flags, or more than three positional fault ids.",
        guidance: {
          next: { kind: "instruction", text: `Repair: ${usageRepair}` },
        },
        repairAction: `Repair: ${usageRepair}`,
        independentObservable:
          "The kernel refused the fault-replay run invocation with exit 2.",
      }),
      replayStation(
        "DOMAIN_FAULT_REPLAY_UNKNOWN_ID",
        "At least one requested id is not in tests/planted-faults/fault-records.",
        "The id argument does not match any record in tests/planted-faults/fault-records.",
      ),
      replayStation(
        "DOMAIN_FAULT_REPLAY_EMPTY",
        "tests/planted-faults/fault-records has no fault record.",
        "tests/planted-faults/fault-records is missing or empty.",
      ),
      replayStation(
        "DOMAIN_FAULT_REPLAY_FAILED",
        "At least one planted fault was SURVIVED, STALE, BROKEN or TIMEOUT.",
        "At least one replayed fault produced a verdict other than KILLED.",
      ),
      replayStation(
        "DOMAIN_FAULT_REPLAY_INVALID",
        "tests/planted-faults/fault-records, a patch file, --changed-since base, --shard, or FAULT_REPLAY_STEP_SECONDS is invalid.",
        "Reading records, resolving the base commit, choosing the shard, or running git failed.",
      ),
    ],
    run: async (input, context) => {
      const root = resolvePlantedFaultRoot(input["--root"]);
      const ids = [
        input.id,
        input["second-id"],
        input["third-id"],
        ...(input["--id"] ?? []),
      ].flatMap((value) => (value === undefined ? [] : [value]));
      try {
        const selection = selectFaultIds(
          root,
          ids,
          input["--changed-since"],
          input["--shard"],
        );
        if (selection.kind === "none")
          return context.result(
            { commandIdentity: replayIdentity, causeCode: succeeded },
            {
              message: `No planted fault patches a file changed since ${selection.short}, so there is nothing to replay.`,
              data: { killed: 0, total: 0, remembered: 0, verdicts: [] },
              effects: noChange,
            },
          );
        const outcome = await runPlantedFaultReplay(
          root,
          selection.ids,
          process.env,
          { fresh: input["--fresh"] === true },
        );
        const { causeCode, message, data } = replayOutcomeFacts(outcome);
        return context.result(
          { commandIdentity: replayIdentity, causeCode },
          { message, data, effects: noChange },
        );
      } catch (error) {
        const stopped = stoppedBySignalExit(error);
        if (stopped !== undefined) {
          process.stderr.write(`${stopped.message}\n`);
          process.exit(stopped.exitCode);
        }
        return context.result(
          {
            commandIdentity: replayIdentity,
            causeCode: "DOMAIN_FAULT_REPLAY_INVALID",
          },
          {
            message: formatPlantedFaultError(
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

const addRepairs = {
  DOMAIN_PLANTED_FAULT_UNCHANGED:
    "pass a source path that the fix commit actually changes.",
  DOMAIN_PLANTED_FAULT_DUPLICATE:
    "plant the fault again by hand to update its patch, or add a new record under another id.",
  DOMAIN_PLANTED_FAULT_INVALID: addInvalidRepair,
} as const;

const pathValue = {
  kind: "string",
  minLength: 1,
  maxLength: 4096,
  choices: null,
  pattern: null,
} as const;

function handoff(reason: string) {
  return {
    handoff: { owner: "human", reason, inspect: [pendingStep] },
  } as const;
}

function addInstructionStation(
  causeCode: keyof typeof addRepairs,
  trigger: string,
  independentObservable: string,
) {
  const repairAction = `Repair: ${addRepairs[causeCode]}`;
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: addIdentity,
    causeCode,
    trigger,
    guidance: { next: { kind: "instruction", text: repairAction } },
    repairAction,
    independentObservable,
  });
}

function addHandoffStation(
  causeCode:
    | "DOMAIN_PLANTED_FAULT_HELD"
    | "DOMAIN_PLANTED_FAULT_UNRESOLVED"
    | "DOMAIN_PLANTED_FAULT_UNAVAILABLE"
    | "DOMAIN_PLANTED_FAULT_PARTIAL"
    | "DOMAIN_PLANTED_FAULT_UNCONFIRMED",
  trigger: string,
  reason: string,
  repairAction: string,
  independentObservable: string,
) {
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: addIdentity,
    causeCode,
    trigger,
    guidance: handoff(reason),
    repairAction,
    independentObservable,
  });
}

export function plantedFaultAddCommand(
  state: FrontDoorState,
  home: string | undefined,
) {
  return changing({
    identity: addIdentity,
    route: ["planted-fault", "add"],
    summary:
      "Record a new planted fault patch and record file in tests/planted-faults/fault-records from a fix commit.",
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
          value: pathValue,
        },
        {
          name: "test-file",
          summary:
            "Repository-relative path of the test file that kills the fault.",
          required: true,
          value: pathValue,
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
    effectClass: "repository-local",
    effects: ["planted-fault.patch", "planted-fault.records"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_PLANTED_FAULT_HELD",
    unresolvedCaseCause: "DOMAIN_PLANTED_FAULT_UNRESOLVED",
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: completed,
        trigger:
          "The reverse patch was written and recorded in tests/planted-faults/fault-records.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "The patch file exists and tests/planted-faults/fault-records holds the new record file.",
      }),
      addInstructionStation(
        "DOMAIN_PLANTED_FAULT_UNCHANGED",
        "The fix commit does not change the named source path.",
        "git diff <sha> <sha>^ -- <source-path> is empty.",
      ),
      addInstructionStation(
        "DOMAIN_PLANTED_FAULT_DUPLICATE",
        "tests/planted-faults/fault-records already lists a fault with the same id.",
        "A record file for <short-sha>-<basename> already exists in tests/planted-faults/fault-records.",
      ),
      addInstructionStation(
        "DOMAIN_PLANTED_FAULT_INVALID",
        "The commit, test file, or existing fault records folder is invalid.",
        "git rev-parse failed, test-file does not exist, or tests/planted-faults/fault-records could not be read.",
      ),
      addHandoffStation(
        "DOMAIN_PLANTED_FAULT_HELD",
        "Another planted-fault add for this repository is running.",
        "Another planted-fault add for this repository is running.",
        addHeldRepair,
        "The state add-on refused with held-lock.",
      ),
      addHandoffStation(
        "DOMAIN_PLANTED_FAULT_UNRESOLVED",
        "An earlier planted-fault add for this repository never finished.",
        "An earlier planted-fault add for this repository never finished.",
        addUnresolvedRepair,
        "The state add-on refused with unresolved-case.",
      ),
      addHandoffStation(
        "DOMAIN_PLANTED_FAULT_UNAVAILABLE",
        "The state folder cannot take a change.",
        "The state folder cannot take a change.",
        addUnavailableRepair,
        "The state add-on refused the transaction.",
      ),
      addHandoffStation(
        "DOMAIN_PLANTED_FAULT_PARTIAL",
        "The patch file was confirmed, and writing the fault record file did not start.",
        "The patch file was written, and the fault record file was not written.",
        addPartialRepair,
        "The planted-fault.patch effect confirmed while planted-fault.records remained.",
      ),
      addHandoffStation(
        "DOMAIN_PLANTED_FAULT_UNCONFIRMED",
        "Writing the patch file or fault record file failed or could not be read back.",
        "The patch file or fault record file write is not confirmed.",
        addUnconfirmedRepair,
        "A planted-fault write read-back returned false or threw.",
      ),
      missingStateHomeRow(addIdentity),
    ],
    run: async (input, context) => {
      if (home === undefined)
        return context.result(
          {
            commandIdentity: addIdentity,
            causeCode: "DOMAIN_STATE_HOME_UNSET",
          },
          { message: missingStateHomeMessage, data: null, effects: noChange },
        );
      const outcome = await executePlantedFaultAdd({
        addIdentity,
        root: resolvePlantedFaultRoot(input["--root"]),
        sha: input.sha,
        sourcePath: input["source-path"],
        testFile: input["test-file"],
        title: input.title,
        state,
        stateContext: context.state,
      });
      if (outcome.kind === "unchanged")
        return context.result(
          { commandIdentity: addIdentity, causeCode: outcome.causeCode },
          { message: outcome.message, data: null, effects: noChange },
        );
      if (outcome.kind === "completed")
        return context.result(
          { commandIdentity: addIdentity, causeCode: completed },
          {
            message: outcome.message,
            data: { ...outcome.fault },
            transaction: outcome.transactionProof,
          },
        );
      return context.result(
        { commandIdentity: addIdentity, causeCode: outcome.causeCode },
        {
          message: outcome.message,
          data: null,
          transaction: outcome.transactionProof,
        },
      );
    },
  });
}
