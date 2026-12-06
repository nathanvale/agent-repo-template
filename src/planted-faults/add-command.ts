import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import { checkoutRoot } from "../programs.ts";
import {
  type FrontDoorState,
  missingStateHomeMessage,
  missingStateHomeRow,
  pendingStep,
  refusalCauseText,
  resolvedPathOf,
  stateHomeVariable,
  stateRefusalRepair,
} from "../state-home.ts";
import { preparePlantedFault } from "./add.ts";
import { quoted } from "./patch.ts";
import { faultRecordsFolder, readRecords, recordFilePath } from "./records.ts";

const completed =
  "SUCCESS_COMPLETED" as const satisfies keyof typeof commonCauses;
const addIdentity = "bun-typescript-template.planted-fault.add";

const idValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

const addRepairs = {
  DOMAIN_PLANTED_FAULT_UNCHANGED:
    "pass a source path that the fix commit actually changes.",
  DOMAIN_PLANTED_FAULT_DUPLICATE:
    "plant the fault again by hand to update its patch, or add a new record under another id.",
  DOMAIN_PLANTED_FAULT_INVALID:
    "pass a valid commit sha, source path, existing test file and title, then run planted-fault add again.",
} as const;

const pendingRepair =
  "run bun run pending to see the unfinished change and its operation id";
const addHeldRepair = `Repair: ${pendingRepair}, wait for the other planted-fault add to end, then run bun run planted-fault:add again.`;
const addUnresolvedRepair = `Repair: ${pendingRepair}, and check tests/planted-faults/ by hand. That repository stays blocked until a qualified close exists.`;
const addUnavailableRepair = `Repair: check that the state folder the message names (${stateHomeVariable}) is a writable folder (bun run pending lists what it holds), then run bun run planted-fault:add again.`;
const addCorruptRepair = `Repair: inspect the state folder (${stateHomeVariable}) with bun run pending and repair or remove the corrupt entry before running bun run planted-fault:add again.`;
const addPartialRepair = `Repair: ${pendingRepair}, check the patch file and ${faultRecordsFolder} by hand. That repository stays blocked until a qualified close exists.`;
const addUnconfirmedRepair = `Repair: ${pendingRepair}, check the patch file and ${faultRecordsFolder} by hand. That repository stays blocked until a qualified close exists.`;

function handoff(reason: string) {
  return {
    handoff: { owner: "human", reason, inspect: [pendingStep] },
  } as const;
}

function addStateCause(kind: string) {
  if (kind === "held-lock") return "DOMAIN_PLANTED_FAULT_HELD" as const;
  if (kind === "unresolved-case")
    return "DOMAIN_PLANTED_FAULT_UNRESOLVED" as const;
  return "DOMAIN_PLANTED_FAULT_UNAVAILABLE" as const;
}

const addStateRepairs = {
  held: addHeldRepair,
  unresolved: addUnresolvedRepair,
  corrupt: addCorruptRepair,
  unavailable: addUnavailableRepair,
} as const;

function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.includes("Repair:") ? raw : `${raw} Repair: ${fallback}`;
}

function failureDetail(error: unknown): string {
  if (error === undefined) return "";
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "unknown error";
  return ` (${text})`;
}

function addOutcomeCause(
  outcome: Awaited<ReturnType<FrontDoorState["transaction"]>>,
  fault: { readonly id: string; readonly patch: string },
  recordRelativePath: string,
  root: string,
  writeError: unknown,
) {
  if (outcome.kind !== "ran")
    return {
      causeCode: addStateCause(outcome.kind),
      message: `Did not add ${fault.id} in ${root}: ${refusalCauseText(outcome)}. ${stateRefusalRepair(outcome, addStateRepairs)}`,
      unchanged: true as const,
    };
  if (outcome.proof.transactionState === "unchanged")
    return {
      causeCode: "DOMAIN_PLANTED_FAULT_UNAVAILABLE" as const,
      message: `Did not add ${fault.id} in ${root}. ${addUnavailableRepair}`,
      unchanged: true as const,
    };
  if (outcome.proof.transactionState === "partially-completed")
    return {
      causeCode: "DOMAIN_PLANTED_FAULT_PARTIAL" as const,
      message: `Wrote ${fault.patch} without writing ${recordRelativePath}${failureDetail(writeError)}. ${addPartialRepair}`,
      unchanged: false as const,
      proof: outcome.proof,
    };
  if (outcome.proof.transactionState !== "completed")
    return {
      causeCode: "DOMAIN_PLANTED_FAULT_UNCONFIRMED" as const,
      message: `Could not confirm ${fault.patch} and ${recordRelativePath}${failureDetail(writeError)}. ${addUnconfirmedRepair}`,
      unchanged: false as const,
      proof: outcome.proof,
    };
  return {
    causeCode: completed,
    message: `Added ${fault.id}. Replay it: bun run fault-replay ${fault.id}`,
    unchanged: false as const,
    proof: outcome.proof,
  };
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
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_UNCHANGED",
        trigger: "The fix commit does not change the named source path.",
        guidance: {
          next: {
            kind: "instruction",
            text: addRepairs.DOMAIN_PLANTED_FAULT_UNCHANGED,
          },
        },
        repairAction: `Repair: ${addRepairs.DOMAIN_PLANTED_FAULT_UNCHANGED}`,
        independentObservable:
          "git diff <sha> <sha>^ -- <source-path> is empty.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_DUPLICATE",
        trigger:
          "tests/planted-faults/fault-records already lists a fault with the same id.",
        guidance: {
          next: {
            kind: "instruction",
            text: addRepairs.DOMAIN_PLANTED_FAULT_DUPLICATE,
          },
        },
        repairAction: `Repair: ${addRepairs.DOMAIN_PLANTED_FAULT_DUPLICATE}`,
        independentObservable:
          "A record file for <short-sha>-<basename> already exists in tests/planted-faults/fault-records.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_INVALID",
        trigger:
          "The commit, test file, or existing fault records folder is invalid.",
        guidance: {
          next: {
            kind: "instruction",
            text: addRepairs.DOMAIN_PLANTED_FAULT_INVALID,
          },
        },
        repairAction: `Repair: ${addRepairs.DOMAIN_PLANTED_FAULT_INVALID}`,
        independentObservable:
          "git rev-parse failed, test-file does not exist, or tests/planted-faults/fault-records could not be read.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_HELD",
        trigger: "Another planted-fault add for this repository is running.",
        guidance: handoff(
          "Another planted-fault add for this repository is running.",
        ),
        repairAction: addHeldRepair,
        independentObservable: "The state add-on refused with held-lock.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_UNRESOLVED",
        trigger:
          "An earlier planted-fault add for this repository never finished.",
        guidance: handoff(
          "An earlier planted-fault add for this repository never finished.",
        ),
        repairAction: addUnresolvedRepair,
        independentObservable: "The state add-on refused with unresolved-case.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_UNAVAILABLE",
        trigger: "The state folder cannot take a change.",
        guidance: handoff("The state folder cannot take a change."),
        repairAction: addUnavailableRepair,
        independentObservable: "The state add-on refused the transaction.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_PARTIAL",
        trigger:
          "The patch file was confirmed, and writing the fault record file did not start.",
        guidance: handoff(
          "The patch file was written, and the fault record file was not written.",
        ),
        repairAction: addPartialRepair,
        independentObservable:
          "The planted-fault.patch effect confirmed while planted-fault.records remained.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: addIdentity,
        causeCode: "DOMAIN_PLANTED_FAULT_UNCONFIRMED",
        trigger:
          "Writing the patch file or fault record file failed or could not be read back.",
        guidance: handoff(
          "The patch file or fault record file write is not confirmed.",
        ),
        repairAction: addUnconfirmedRepair,
        independentObservable:
          "A planted-fault write read-back returned false or threw.",
      }),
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
      const root = resolve(input["--root"] ?? checkoutRoot);
      let prepared: ReturnType<typeof preparePlantedFault>;
      try {
        prepared = preparePlantedFault(
          root,
          input.sha,
          input["source-path"],
          input["test-file"],
          input.title,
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
      if (prepared.kind === "unchanged")
        return context.result(
          {
            commandIdentity: addIdentity,
            causeCode: "DOMAIN_PLANTED_FAULT_UNCHANGED",
          },
          {
            message: `${prepared.short} does not change ${prepared.sourcePath}. Repair: pass a path that git diff --name-only ${prepared.short}^ ${prepared.short} lists.`,
            data: null,
            effects: noChange,
          },
        );
      const patchFile = join(root, prepared.fault.patch);
      const recordRelativePath = recordFilePath(prepared.fault.id);
      const recordFile = join(root, recordRelativePath);
      const scopeKey = resolvedPathOf(join(root, faultRecordsFolder));
      let lockedDuplicate = false;
      let lockedInvalid: unknown;
      let writeError: unknown;
      const outcome = await state.transaction(
        context.state,
        {
          command: addIdentity,
          scope: { resources: [{ resource: "fault-records", key: scopeKey }] },
          facts: { root, id: prepared.fault.id },
        },
        async (transaction) => {
          const loaded = readRecords(root);
          if (loaded.kind === "refused") {
            lockedInvalid = new Error(loaded.message);
            return;
          }
          if (
            loaded.records.some(
              (each) =>
                each.id.toLowerCase() === prepared.fault.id.toLowerCase(),
            )
          ) {
            lockedDuplicate = true;
            return;
          }
          const nextRecord = `${JSON.stringify(prepared.fault, null, 2)}\n`;
          let patchConfirmed = false;
          await transaction.record(
            "planted-fault.patch",
            () => {
              try {
                mkdirSync(dirname(patchFile), { recursive: true });
                writeFileSync(patchFile, prepared.reverse);
              } catch (error) {
                writeError = error;
                throw error;
              }
              return Promise.resolve();
            },
            () => {
              patchConfirmed =
                readFileSync(patchFile, "utf8") === prepared.reverse;
              return Promise.resolve(patchConfirmed);
            },
          );
          if (!patchConfirmed) return;
          await transaction.record(
            "planted-fault.records",
            () => {
              try {
                mkdirSync(dirname(recordFile), { recursive: true });
                writeFileSync(recordFile, nextRecord);
              } catch (error) {
                writeError = error;
                throw error;
              }
              return Promise.resolve();
            },
            () =>
              Promise.resolve(readFileSync(recordFile, "utf8") === nextRecord),
          );
        },
      );
      if (lockedInvalid !== undefined)
        return context.result(
          {
            commandIdentity: addIdentity,
            causeCode: "DOMAIN_PLANTED_FAULT_INVALID",
          },
          {
            message: errorMessage(
              lockedInvalid,
              addRepairs.DOMAIN_PLANTED_FAULT_INVALID,
            ),
            data: null,
            effects: noChange,
          },
        );
      if (lockedDuplicate)
        return context.result(
          {
            commandIdentity: addIdentity,
            causeCode: "DOMAIN_PLANTED_FAULT_DUPLICATE",
          },
          {
            message: `${faultRecordsFolder} already lists ${prepared.fault.id}. Repair: plant it again by hand, run git diff -- ${quoted(prepared.sourcePath)} > ${quoted(prepared.fault.patch)}, then undo the planted edit; or add the new record by hand under another id.`,
            data: null,
            effects: noChange,
          },
        );
      const classified = addOutcomeCause(
        outcome,
        prepared.fault,
        recordRelativePath,
        root,
        writeError,
      );
      if (classified.unchanged)
        return context.result(
          { commandIdentity: addIdentity, causeCode: classified.causeCode },
          { message: classified.message, data: null, effects: noChange },
        );
      if (classified.causeCode === completed)
        return context.result(
          { commandIdentity: addIdentity, causeCode: completed },
          {
            message: classified.message,
            data: { ...prepared.fault },
            transaction: classified.proof,
          },
        );
      return context.result(
        { commandIdentity: addIdentity, causeCode: classified.causeCode },
        {
          message: classified.message,
          data: null,
          transaction: classified.proof,
        },
      );
    },
  });
}
