import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { faultResultStoreVariable } from "../../scripts/test-run.ts";
import { templateCacheFolder } from "../shared/state-home.ts";
import { gitOrThrow, sourceAt } from "./git.ts";
import { hunksOf, patchTextAt, place, quoted } from "./patch.ts";
import { type Fault, recordFilePath } from "./records.ts";
import type { Verdict } from "./verdict.ts";

export type FaultKey = string & { readonly __brand: "FaultKey" };

function isFaultKey(value: unknown): value is FaultKey {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

// Accepted decision (Nathan, 11 December 2026, 08:20), spec choices 1 and 2:
// storeVersion is bumped by hand when the Verdict or replay rules change, and
// the Bun version, mise.lock and both tsconfig files join the key.
export type FaultKeyParts = {
  readonly storeVersion: string;
  readonly bunVersion: string;
  readonly sharedFiles: readonly string[];
};

export const faultKeyParts: FaultKeyParts = {
  storeVersion: "1",
  bunVersion: Bun.version,
  sharedFiles: [
    "bun.lock",
    "mise.toml",
    "bunfig.toml",
    "mise.lock",
    "tsconfig.json",
    "tsconfig.base.json",
  ],
};

function blobIds(root: string, commit: string): ReadonlyMap<string, string> {
  const listed = gitOrThrow(root, [
    "ls-tree",
    "-r",
    "-z",
    "--full-tree",
    commit,
  ]);
  const blobs = new Map<string, string>();
  for (const line of listed.split("\0")) {
    const tab = line.indexOf("\t");
    const [, , id] = line.slice(0, tab).split(" ");
    if (tab !== -1 && id !== undefined) blobs.set(line.slice(tab + 1), id);
  }
  return blobs;
}

// Interface: an absent path hashes as null, which no blob id (the empty
// file's included) is, so making an absent part empty changes the key.
export function faultKeyAt(
  root: string,
  commit: string,
  parts: FaultKeyParts,
): (fault: Fault) => FaultKey {
  const blobs = blobIds(root, commit);
  const atCommit = sourceAt(root, commit);
  return (fault) => {
    const patch = patchTextAt(atCommit, root, fault);
    const placement = place(fault.patch, patch, atCommit);
    const paths = new Set([
      recordFilePath(fault.id),
      fault.patch,
      fault.testFile,
      ...hunksOf(patch).map(({ path }) => path),
      ...(placement.kind === "placed"
        ? placement.files.keys()
        : placement.candidates),
      ...parts.sharedFiles,
    ]);
    const files = [...paths]
      .toSorted()
      .map((path) => [path, blobs.get(path) ?? null]);
    const key = createHash("sha256")
      .update(
        JSON.stringify({
          storeVersion: parts.storeVersion,
          bunVersion: parts.bunVersion,
          files,
        }),
      )
      .digest("hex");
    if (!isFaultKey(key)) throw new Error(`SHA-256 gave ${quoted(key)}.`);
    return key;
  };
}

type StoreLocation =
  | { readonly kind: "folder"; readonly folder: string }
  | { readonly kind: "off" }
  | { readonly kind: "none"; readonly reason: string };

const storeRepair = `Repair: set ${faultResultStoreVariable} to an absolute folder or to off, or set XDG_CACHE_HOME or HOME to an absolute folder.`;

function storeLocation(
  environment: Readonly<Record<string, string | undefined>>,
): StoreLocation {
  const given = environment[faultResultStoreVariable];
  if (given === "off") return { kind: "off" };
  if (given !== undefined)
    return isAbsolute(given)
      ? { kind: "folder", folder: resolve(given) }
      : {
          kind: "none",
          reason: `${faultResultStoreVariable} is ${quoted(given)}, neither an absolute folder nor off, so this run remembers no planted fault. ${storeRepair}`,
        };
  const cache = templateCacheFolder(environment);
  if (cache === undefined)
    return {
      kind: "none",
      reason: `XDG_CACHE_HOME and HOME give no absolute cache folder, so this run remembers no planted fault. ${storeRepair}`,
    };
  return { kind: "folder", folder: join(cache, "fault-results") };
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export type FaultResult = { readonly key: FaultKey; readonly time: string };

type EntryTrust =
  | { readonly kind: "trusted"; readonly result: FaultResult }
  | { readonly kind: "untrusted"; readonly reason: string };

// Accepted decision (Nathan, 11 December 2026, 08:20), spec Trust: an entry is
// trusted only if it parses, names the same key and fault id, and says KILLED.
function entryTrust(text: string, key: FaultKey, id: Fault["id"]): EntryTrust {
  const parsed = parsedJson(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return { kind: "untrusted", reason: "it does not parse as a JSON object" };
  const fields: ReadonlyMap<string, unknown> = new Map<string, unknown>(
    Object.entries(parsed),
  );
  const time = fields.get("time");
  if (typeof time !== "string")
    return { kind: "untrusted", reason: "it has no time" };
  if (fields.get("key") !== key)
    return { kind: "untrusted", reason: "it names another Fault key" };
  if (fields.get("id") !== id)
    return { kind: "untrusted", reason: "it names another planted fault" };
  if (fields.get("verdict") !== "KILLED")
    return { kind: "untrusted", reason: "its verdict is not KILLED" };
  return { kind: "trusted", result: { key, time } };
}

function isMissingFile(error: unknown): boolean {
  return Reflect.get(Object(error), "code") === "ENOENT";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Interface: concurrent replays share one folder with no lock; each writes a
// file only it names and renames it into place, so a reader sees no entry or a
// whole one.
function writeEntry(folder: string, key: FaultKey, text: string): void {
  mkdirSync(folder, { recursive: true });
  const temporary = join(folder, `.${key}.${process.pid}.${randomUUID()}.tmp`);
  try {
    const handle = openSync(temporary, "wx");
    try {
      writeSync(handle, text);
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
    renameSync(temporary, join(folder, `${key}.json`));
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export type FaultResultStore = {
  readonly remembered: (fault: Fault) => FaultResult | undefined;
  readonly record: (fault: Fault, verdict: Verdict) => void;
  readonly notes: () => readonly string[];
};

// Accepted decision (Nathan, 11 December 2026, 08:20), spec No store: a
// folder that cannot be written is no store, even when its entries read.
function writeRefusal(folder: string): string | undefined {
  if (!existsSync(folder)) return undefined;
  try {
    accessSync(folder, constants.W_OK);
    return undefined;
  } catch (error) {
    return errorText(error);
  }
}

const noStore = (notes: readonly string[]): FaultResultStore => ({
  remembered: () => undefined,
  record: () => undefined,
  notes: () => notes,
});

export function openFaultResultStore({
  root,
  commit,
  environment,
  fresh,
}: {
  readonly root: string;
  readonly commit: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly fresh: boolean;
}): FaultResultStore {
  const location = storeLocation(environment);
  if (location.kind === "off") return noStore([]);
  if (location.kind === "none") return noStore([location.reason]);
  const { folder } = location;
  const unwritable = writeRefusal(folder);
  if (unwritable !== undefined)
    return noStore([
      `The Fault result store at ${folder} cannot be written (${unwritable}), so this run remembers no planted fault: a failed Verdict could not remove its entry. ${storeRepair}`,
    ]);
  const notes: string[] = [];
  let keyFor: ((fault: Fault) => FaultKey) | undefined;
  const keyOf = (fault: Fault): FaultKey | undefined => {
    try {
      keyFor ??= faultKeyAt(root, commit, faultKeyParts);
      return keyFor(fault);
    } catch {
      return undefined;
    }
  };
  const entryFile = (key: FaultKey) => join(folder, `${key}.json`);
  let unreadable = false;
  let writeFailed = false;
  const read = (key: FaultKey): string | undefined => {
    try {
      return readFileSync(entryFile(key), "utf8");
    } catch (error) {
      if (!isMissingFile(error) && !unreadable) {
        unreadable = true;
        notes.push(
          `Could not read the Fault result store at ${folder} (${errorText(error)}), so this run replays the planted faults it cannot read. ${storeRepair}`,
        );
      }
      return undefined;
    }
  };
  return {
    remembered: (fault) => {
      if (fresh) return undefined;
      const key = keyOf(fault);
      if (key === undefined) return undefined;
      const text = read(key);
      if (text === undefined) return undefined;
      const trust = entryTrust(text, key, fault.id);
      if (trust.kind === "trusted") return trust.result;
      notes.push(
        `The Fault result store entry ${entryFile(key)} for ${fault.id} is not trusted (${trust.reason}), so ${fault.id} was replayed. Its replay rewrites or removes the entry.`,
      );
      return undefined;
    },
    record: (fault, verdict) => {
      const key = keyOf(fault);
      if (key === undefined) return;
      try {
        if (verdict.kind !== "KILLED") {
          rmSync(entryFile(key), { force: true });
          return;
        }
        writeEntry(
          folder,
          key,
          `${JSON.stringify({
            key,
            id: fault.id,
            verdict: verdict.kind,
            failing: verdict.failing,
            commit,
            bunVersion: faultKeyParts.bunVersion,
            time: new Date().toISOString(),
          })}\n`,
        );
      } catch (error) {
        if (!writeFailed) {
          writeFailed = true;
          notes.push(
            `Could not write the Fault result store at ${folder} (${errorText(error)}), so this run's verdicts are not all remembered. ${storeRepair}`,
          );
        }
      }
    },
    notes: () => notes,
  };
}
