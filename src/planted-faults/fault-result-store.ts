import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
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
import { hunksOf, patchText, place, quoted } from "./patch.ts";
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
    const patch = atCommit.read(fault.patch) ?? patchText(root, fault);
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

function trusted(
  text: string,
  key: FaultKey,
  id: Fault["id"],
): FaultResult | undefined {
  const parsed = parsedJson(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return undefined;
  const fields: ReadonlyMap<string, unknown> = new Map<string, unknown>(
    Object.entries(parsed),
  );
  const time = fields.get("time");
  if (
    fields.get("key") !== key ||
    fields.get("id") !== id ||
    fields.get("verdict") !== "KILLED" ||
    typeof time !== "string"
  )
    return undefined;
  return { key, time };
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
  parts = faultKeyParts,
  now = () => new Date(),
}: {
  readonly root: string;
  readonly commit: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly fresh: boolean;
  readonly parts?: FaultKeyParts;
  readonly now?: () => Date;
}): FaultResultStore {
  const location = storeLocation(environment);
  if (location.kind === "off") return noStore([]);
  if (location.kind === "none") return noStore([location.reason]);
  const { folder } = location;
  const notes: string[] = [];
  let keyFor: ((fault: Fault) => FaultKey) | undefined;
  const keyOf = (fault: Fault): FaultKey | undefined => {
    try {
      keyFor ??= faultKeyAt(root, commit, parts);
      return keyFor(fault);
    } catch {
      return undefined;
    }
  };
  const entryFile = (key: FaultKey) => join(folder, `${key}.json`);
  return {
    remembered: (fault) => {
      if (fresh) return undefined;
      const key = keyOf(fault);
      if (key === undefined) return undefined;
      try {
        return trusted(readFileSync(entryFile(key), "utf8"), key, fault.id);
      } catch {
        return undefined;
      }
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
            bunVersion: parts.bunVersion,
            time: now().toISOString(),
          })}\n`,
        );
      } catch (error) {
        if (notes.length === 0)
          notes.push(
            `Could not write the Fault result store at ${folder} (${error instanceof Error ? error.message : String(error)}), so this run's verdicts are not all remembered. ${storeRepair}`,
          );
      }
    },
    notes: () => notes,
  };
}
