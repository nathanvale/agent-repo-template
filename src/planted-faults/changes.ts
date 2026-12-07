import { git, gitOrThrow, sourceAt } from "./git.ts";
import { hunksOf, patchText, place } from "./patch.ts";
import {
  type Fault,
  faultRecordsFolder,
  readRecordsOrThrow,
  recordFilePath,
} from "./records.ts";

const faultRecordsFile = "tests/planted-faults/fault-records.json";

function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function sameFaultContent(current: Fault, previous: unknown): boolean {
  if (
    typeof previous !== "object" ||
    previous === null ||
    Array.isArray(previous)
  )
    return false;
  const own = new Map(Object.entries(previous));
  return (
    own.get("id") === current.id &&
    own.get("patch") === current.patch &&
    own.get("testFile") === current.testFile &&
    own.get("title") === current.title &&
    own.get("source") === current.source &&
    own.get("removesBound") === current.removesBound
  );
}

function isEntryList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function fieldsOf(entry: object): ReadonlyMap<string, unknown> {
  return new Map(Object.entries(entry));
}

function singleFileRecordsAt(
  read: (path: string) => string | undefined,
): ReadonlyMap<string, unknown> {
  const parsed = parseJson(read(faultRecordsFile));
  if (!isEntryList(parsed)) return new Map();
  const byId = new Map<string, unknown>();
  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry))
      continue;
    const id = fieldsOf(entry).get("id");
    if (typeof id === "string") byId.set(id, entry);
  }
  return byId;
}

function baseRecordLookup(
  root: string,
  base: string,
  read: (path: string) => string | undefined,
): (id: Fault["id"]) => unknown {
  const folderType = git(root, [
    "cat-file",
    "-t",
    `${base}:${faultRecordsFolder}`,
  ]);
  if (folderType.ok && folderType.stdout.trim() === "tree")
    return (id) => parseJson(read(recordFilePath(id)));
  let singleFile: ReadonlyMap<string, unknown> | undefined;
  return (id) => {
    singleFile ??= singleFileRecordsAt(read);
    return singleFile.get(id);
  };
}

export function faultsTouchedSince(root: string, base: string): string[] {
  if (!git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).ok)
    throw new Error(
      `${base} is not a commit in this repository. Repair: pass a commit or branch, such as origin/main.`,
    );
  const changed = new Set(
    gitOrThrow(root, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      base,
      "HEAD",
    ])
      .split("\0")
      .filter((path) => path !== ""),
  );
  const atBase = sourceAt(root, base);
  const baseRecordOf = baseRecordLookup(root, base, (path) =>
    atBase.read(path),
  );
  const recordChanged = (fault: Fault): boolean =>
    changed.has(recordFilePath(fault.id)) &&
    !sameFaultContent(fault, baseRecordOf(fault.id));
  const patched = (fault: Fault): string[] => {
    const text = patchText(root, fault);
    const placement = place(fault.patch, text, atBase);
    return [
      ...hunksOf(text).map(({ path }) => path),
      ...(placement.kind === "placed"
        ? placement.files.keys()
        : placement.candidates),
    ];
  };
  return readRecordsOrThrow(root)
    .filter(
      (fault) =>
        recordChanged(fault) ||
        changed.has(fault.patch) ||
        changed.has(fault.testFile) ||
        patched(fault).some((path) => changed.has(path)),
    )
    .map(({ id }) => id);
}
