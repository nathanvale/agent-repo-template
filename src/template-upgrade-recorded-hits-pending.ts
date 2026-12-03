import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { RECORDED_HITS_FILES } from "./recipe.ts";
import {
  asRecord,
  parseJsonObjectText,
  readWorktreeFileBytes,
} from "./template-upgrade-recorded-hits-growth.ts";

const PENDING_STATE_FILE = "state.json";
const PENDING_FILES_DIR = "files";

const LEGACY_PENDING_KEYS: Readonly<Record<string, string>> = {
  "recorded-hits/fallow-dead-code.json": "fallow-dead-code-recorded-hits.json",
  "recorded-hits/fallow-duplicates.json":
    "fallow-duplicates-recorded-hits.json",
  "recorded-hits/fallow-health.json": "fallow-health-recorded-hits.json",
  "recorded-hits/file-size.json": "scripts/file-size-recorded-hits.json",
};

function readBooleanPresence(
  statePath: string,
  key: string,
  value: unknown,
): boolean {
  if (typeof value === "boolean") return value;
  throw new Error(
    `Pending recorded-hits manifest ${statePath} has a non-boolean entry for ${key}: ${JSON.stringify(value)}. Repair: delete ${statePath} after verifying recorded-hits files, then rerun template-upgrade.`,
  );
}

function readSnapshotEntry(
  pendingDir: string,
  statePath: string,
  filesMap: Readonly<Record<string, unknown>>,
  file: string,
): Uint8Array | undefined {
  if (Object.hasOwn(filesMap, file)) {
    return readBooleanPresence(statePath, file, filesMap[file])
      ? readFileSync(join(pendingDir, PENDING_FILES_DIR, basename(file)))
      : undefined;
  }
  const legacyKey = LEGACY_PENDING_KEYS[file];
  if (legacyKey !== undefined && Object.hasOwn(filesMap, legacyKey)) {
    return readBooleanPresence(statePath, legacyKey, filesMap[legacyKey])
      ? readFileSync(join(pendingDir, PENDING_FILES_DIR, basename(legacyKey)))
      : undefined;
  }
  return undefined;
}

export type PendingAction = "record-new" | "refresh-changed";

export interface PendingSnapshotState {
  readonly action: PendingAction;
  readonly snapshots: ReadonlyMap<string, Uint8Array | undefined>;
}

function parsePendingAction(value: unknown): PendingAction | undefined {
  return value === "record-new" || value === "refresh-changed"
    ? value
    : undefined;
}

export function writePendingSnapshots(
  pendingDir: string,
  targetCommit: string,
  action: PendingAction,
  snapshots: ReadonlyMap<string, Uint8Array | undefined>,
): void {
  const filesDir = join(pendingDir, PENDING_FILES_DIR);
  rmSync(pendingDir, { force: true, recursive: true });
  mkdirSync(filesDir, { recursive: true });
  const filePresence: Record<string, boolean> = {};
  for (const [file, bytes] of snapshots) {
    filePresence[file] = bytes !== undefined;
    if (bytes !== undefined) {
      writeFileSync(join(filesDir, basename(file)), bytes);
    }
  }
  const statePath = join(pendingDir, PENDING_STATE_FILE);
  const tempStatePath = `${statePath}.tmp`;
  writeFileSync(
    tempStatePath,
    `${JSON.stringify({ targetCommit, action, files: filePresence }, null, 2)}\n`,
  );
  renameSync(tempStatePath, statePath);
}

export function readPendingSnapshots(
  pendingDir: string,
): PendingSnapshotState | undefined {
  const statePath = join(pendingDir, PENDING_STATE_FILE);
  if (!existsSync(statePath)) {
    if (existsSync(pendingDir)) {
      rmSync(pendingDir, { force: true, recursive: true });
    }
    return undefined;
  }
  const parsed = parseJsonObjectText(readFileSync(statePath, "utf8"));
  const action =
    parsed === undefined ? undefined : parsePendingAction(parsed.action);
  const filesMap = parsed === undefined ? undefined : asRecord(parsed.files);
  if (action === undefined || filesMap === undefined) {
    return undefined;
  }
  const snapshots = new Map<string, Uint8Array | undefined>();
  for (const file of RECORDED_HITS_FILES) {
    snapshots.set(
      file,
      readSnapshotEntry(pendingDir, statePath, filesMap, file),
    );
  }
  return { action, snapshots };
}

export function readWorktreeSnapshots(
  worktree: string,
): Map<string, Uint8Array | undefined> {
  const snapshots = new Map<string, Uint8Array | undefined>();
  for (const file of RECORDED_HITS_FILES) {
    snapshots.set(file, readWorktreeFileBytes(join(worktree, file)));
  }
  return snapshots;
}
