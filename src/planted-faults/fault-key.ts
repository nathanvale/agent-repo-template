import { createHash } from "node:crypto";
import { gitOrThrow, sourceAt } from "./git.ts";
import { hunksOf, patchTextAt, place, quoted } from "./patch.ts";
import { type Fault, recordFilePath } from "./records.ts";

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
