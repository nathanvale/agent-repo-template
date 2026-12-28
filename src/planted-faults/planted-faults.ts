import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { commonCauses, StateCapability } from "agent-cli-kernel";
import { checkoutRoot } from "../shared/programs.ts";
import {
  type FrontDoorState,
  refusalCauseText,
  resolvedPathOf,
  stateHomeVariable,
  stateRefusalRepair,
} from "../shared/state-home.ts";
import { preparePlantedFault } from "./add.ts";
import { faultsTouchedSince, refusalsWithoutFault } from "./changes.ts";
import { gitOrThrow } from "./git.ts";
import { quoted } from "./patch.ts";
import {
  faultRecordsFolder,
  readRecords,
  readRecordsOrThrow,
  recordFilePath,
} from "./records.ts";
import { type ReplayOutcome, runReplay, StoppedBySignal } from "./replay.ts";

const succeeded =
  "SUCCESS_UNCHANGED" as const satisfies keyof typeof commonCauses;
const completed =
  "SUCCESS_COMPLETED" as const satisfies keyof typeof commonCauses;

export const plantedFaultRecordsDir = faultRecordsFolder;

export async function refusalsWithoutPlantedFault(root: string, base: string) {
  return await refusalsWithoutFault(root, base);
}

export const replayInvalidRepair =
  "fix the fault record, patch file, base commit, shard or environment setting the message names, then run bun run fault-replay again.";

export const addInvalidRepair =
  "pass a valid commit sha, source path, existing test file and title, then run planted-fault add again.";

const pendingRepair =
  "run bun run pending to see the unfinished change and its operation id";
export const addHeldRepair = `Repair: ${pendingRepair}, wait for the other planted-fault add to end, then run bun run planted-fault:add again.`;
export const addUnresolvedRepair = `Repair: ${pendingRepair}, and check tests/planted-faults/ by hand. That repository stays blocked until a qualified close exists.`;
export const addUnavailableRepair = `Repair: check that the state folder the message names (${stateHomeVariable}) is a writable folder (bun run pending lists what it holds), then run bun run planted-fault:add again.`;
const addCorruptRepair = `Repair: inspect the state folder (${stateHomeVariable}) with bun run pending and repair or remove the corrupt entry before running bun run planted-fault:add again.`;
export const addPartialRepair = `Repair: ${pendingRepair}, inspect the written patch file and missing record under ${faultRecordsFolder} by hand. That repository stays blocked until a qualified close exists.`;
export const addUnconfirmedRepair = `Repair: ${pendingRepair}, verify both the patch file and ${faultRecordsFolder} on disk by hand. That repository stays blocked until a qualified close exists.`;

const addStateRepairs = {
  held: addHeldRepair,
  unresolved: addUnresolvedRepair,
  corrupt: addCorruptRepair,
  unavailable: addUnavailableRepair,
} as const;

export function resolvePlantedFaultRoot(
  rootOption: string | undefined,
): string {
  return resolve(rootOption ?? checkoutRoot);
}

export function formatPlantedFaultError(
  error: unknown,
  fallback: string,
): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.includes("Repair:") ? raw : `${raw} Repair: ${fallback}`;
}

export function shardFaultIds(root: string, shard: string): readonly string[] {
  const faults = readRecordsOrThrow(root);
  const [index = 0, count = 0] = shard.split("/").map(Number);
  if (index < 1 || index > count)
    throw new Error(
      `--shard ${shard} names no shard: the index runs from 1 to the count, as in --shard 1/4.`,
    );
  if (faults.length > 0 && count > faults.length)
    throw new Error(
      `--shard ${shard} would leave a shard with nothing to replay: ${faultRecordsFolder} holds ${faults.length} fault records, so the count is at most ${faults.length}.`,
    );
  return faults
    .filter((_, position) => position % count === index - 1)
    .map(({ id }) => id);
}

export function selectFaultIds(
  root: string,
  ids: readonly string[],
  changedSince: string | undefined,
  shard?: string,
):
  | { readonly kind: "none"; readonly short: string }
  | { readonly kind: "ids"; readonly ids: readonly string[] } {
  if (shard !== undefined)
    return { kind: "ids", ids: shardFaultIds(root, shard) };
  if (changedSince === undefined) return { kind: "ids", ids };
  if (readRecordsOrThrow(root).length === 0) return { kind: "ids", ids: [] };
  const touched = faultsTouchedSince(root, changedSince);
  if (touched.length > 0) return { kind: "ids", ids: touched };
  return {
    kind: "none",
    short: gitOrThrow(root, ["rev-parse", "--short", changedSince]).trim(),
  };
}

export async function runPlantedFaultReplay(
  root: string,
  ids: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  options: { readonly fresh?: boolean } = {},
): Promise<ReplayOutcome> {
  return runReplay(root, ids, env, options);
}

export function stoppedBySignalExit(
  error: unknown,
): { readonly message: string; readonly exitCode: number } | undefined {
  if (!(error instanceof StoppedBySignal)) return undefined;
  return {
    message: error.message,
    exitCode: 128 + constants.signals[error.signal],
  };
}

export function replayOutcomeFacts(outcome: ReplayOutcome) {
  if (outcome.kind === "unknown")
    return {
      causeCode: "DOMAIN_FAULT_REPLAY_UNKNOWN_ID" as const,
      message: `No fault record ${outcome.unknown.join(", ")} in ${faultRecordsFolder}. Repair: pass an id that folder lists.`,
      data: null,
    };
  if (outcome.kind === "empty")
    return {
      causeCode: "DOMAIN_FAULT_REPLAY_EMPTY" as const,
      message: `${faultRecordsFolder} has no fault record, so this gate checks nothing. Repair: add one with bun run planted-fault:add, or remove the fault-replay gate.`,
      data: null,
    };
  if (outcome.kind === "aborted") {
    const failure = formatPlantedFaultError(outcome.error, replayInvalidRepair);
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
    message: outcome.message.trimEnd(),
    data: {
      killed: outcome.killed,
      total: outcome.total,
      remembered: outcome.remembered,
      verdicts: outcome.verdicts.map((entry) => ({ ...entry })),
    },
  };
}

function addStateCause(kind: string) {
  if (kind === "held-lock") return "DOMAIN_PLANTED_FAULT_HELD" as const;
  if (kind === "unresolved-case")
    return "DOMAIN_PLANTED_FAULT_UNRESOLVED" as const;
  return "DOMAIN_PLANTED_FAULT_UNAVAILABLE" as const;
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

export type PlantedFaultAddResult =
  | {
      readonly kind: "unchanged";
      readonly causeCode:
        | "DOMAIN_PLANTED_FAULT_INVALID"
        | "DOMAIN_PLANTED_FAULT_UNCHANGED"
        | "DOMAIN_PLANTED_FAULT_DUPLICATE"
        | "DOMAIN_PLANTED_FAULT_HELD"
        | "DOMAIN_PLANTED_FAULT_UNRESOLVED"
        | "DOMAIN_PLANTED_FAULT_UNAVAILABLE";
      readonly message: string;
    }
  | {
      readonly kind: "completed";
      readonly message: string;
      readonly fault: {
        readonly id: string;
        readonly patch: string;
        readonly testFile: string;
        readonly title: string;
        readonly source: string;
      };
      readonly transactionProof: Extract<
        Awaited<ReturnType<FrontDoorState["transaction"]>>,
        { readonly kind: "ran" }
      >["proof"];
    }
  | {
      readonly kind: "transaction-failed";
      readonly causeCode:
        | "DOMAIN_PLANTED_FAULT_PARTIAL"
        | "DOMAIN_PLANTED_FAULT_UNCONFIRMED";
      readonly message: string;
      readonly transactionProof: Extract<
        Awaited<ReturnType<FrontDoorState["transaction"]>>,
        { readonly kind: "ran" }
      >["proof"];
    };

export async function executePlantedFaultAdd(params: {
  readonly addIdentity: string;
  readonly root: string;
  readonly sha: string;
  readonly sourcePath: string;
  readonly testFile: string;
  readonly title: string;
  readonly state: FrontDoorState;
  readonly stateContext: StateCapability<
    "planted-fault.patch" | "planted-fault.records"
  >;
}): Promise<PlantedFaultAddResult> {
  const { addIdentity, root, sha, sourcePath, testFile, title, state } = params;
  let prepared: ReturnType<typeof preparePlantedFault>;
  try {
    prepared = preparePlantedFault(root, sha, sourcePath, testFile, title);
  } catch (error) {
    return {
      kind: "unchanged",
      causeCode: "DOMAIN_PLANTED_FAULT_INVALID",
      message: formatPlantedFaultError(error, addInvalidRepair),
    };
  }
  if (prepared.kind === "unchanged")
    return {
      kind: "unchanged",
      causeCode: "DOMAIN_PLANTED_FAULT_UNCHANGED",
      message: `${prepared.short} does not change ${prepared.sourcePath}. Repair: pass a path that git diff --name-only ${prepared.short}^ ${prepared.short} lists.`,
    };
  const patchFile = join(root, prepared.fault.patch);
  const recordRelativePath = recordFilePath(prepared.fault.id);
  const recordFile = join(root, recordRelativePath);
  const scopeKey = resolvedPathOf(join(root, faultRecordsFolder));
  let lockedDuplicate = false;
  let lockedInvalid: unknown;
  let writeError: unknown;
  const outcome = await state.transaction(
    params.stateContext,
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
          (each) => each.id.toLowerCase() === prepared.fault.id.toLowerCase(),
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
          patchConfirmed = readFileSync(patchFile, "utf8") === prepared.reverse;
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
        () => Promise.resolve(readFileSync(recordFile, "utf8") === nextRecord),
      );
    },
  );
  if (lockedInvalid !== undefined)
    return {
      kind: "unchanged",
      causeCode: "DOMAIN_PLANTED_FAULT_INVALID",
      message: formatPlantedFaultError(lockedInvalid, addInvalidRepair),
    };
  if (lockedDuplicate)
    return {
      kind: "unchanged",
      causeCode: "DOMAIN_PLANTED_FAULT_DUPLICATE",
      message: `${faultRecordsFolder} already lists ${prepared.fault.id}. Repair: plant it again by hand, run git diff -- ${quoted(prepared.sourcePath)} > ${quoted(prepared.fault.patch)}, then undo the planted edit; or add the new record by hand under another id.`,
    };
  const classified = addOutcomeCause(
    outcome,
    prepared.fault,
    recordRelativePath,
    root,
    writeError,
  );
  if (classified.unchanged)
    return {
      kind: "unchanged",
      causeCode: classified.causeCode,
      message: classified.message,
    };
  if (classified.causeCode === completed)
    return {
      kind: "completed",
      message: classified.message,
      fault: prepared.fault,
      transactionProof: classified.proof,
    };
  return {
    kind: "transaction-failed",
    causeCode: classified.causeCode,
    message: classified.message,
    transactionProof: classified.proof,
  };
}
