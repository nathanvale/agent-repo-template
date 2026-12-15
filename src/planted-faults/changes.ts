import { blobsAt, git, gitOrThrow, sourceAt } from "./git.ts";
import {
  type Hunk,
  hunksOf,
  movedAnchorLine,
  patchText,
  place,
} from "./patch.ts";
import {
  type Fault,
  faultRecordsFolder,
  readRecordsOrThrow,
  recordFilePath,
} from "./records.ts";
import {
  type RefusalWithoutFault,
  refusalsWithoutFaultIn,
} from "./refusal-coverage.ts";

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

function forkPoint(root: string, base: string, head = "HEAD"): string {
  if (!git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).ok)
    throw new Error(
      `${base} is not a commit in this repository. Repair: pass a commit or branch, such as origin/main.`,
    );
  const found = git(root, ["merge-base", base, head]);
  if (found.exitCode === 1)
    throw new Error(
      `${base} shares no history with ${head}, so there is no point where this branch left it to compare with. Repair: run git fetch origin (in a shallow clone, git fetch --unshallow origin), then run this command again.`,
    );
  if (!found.ok)
    throw new Error(
      `git merge-base ${base} ${head} failed: ${found.stderr.trim()}. Repair: run it by hand in ${root} to see why, then run this command again.`,
    );
  return found.stdout.trim();
}

export function faultsTouchedSince(root: string, base: string): string[] {
  const from = forkPoint(root, base);
  const changed = new Set(
    gitOrThrow(root, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      from,
      "HEAD",
    ])
      .split("\0")
      .filter((path) => path !== ""),
  );
  const atBase = sourceAt(root, from);
  const baseRecordOf = baseRecordLookup(root, from, (path) =>
    atBase.read(path),
  );
  const changedAtBase = [...changed].flatMap((path) => atBase.read(path) ?? []);
  const recordChanged = (fault: Fault): boolean =>
    changed.has(recordFilePath(fault.id)) &&
    !sameFaultContent(fault, baseRecordOf(fault.id));
  const mayMoveInto = (hunk: Hunk): boolean => {
    const line = movedAnchorLine(hunk);
    return (
      line !== undefined && changedAtBase.some((text) => text.includes(line))
    );
  };
  const patched = (fault: Fault): boolean => {
    const text = patchText(root, fault);
    const hunks = hunksOf(text);
    if (hunks.some(({ path }) => changed.has(path))) return true;
    if (!hunks.some(mayMoveInto)) return false;
    const placement = place(fault.patch, text, atBase);
    const placed =
      placement.kind === "placed"
        ? [...placement.files.keys()]
        : placement.candidates;
    return placed.some((path) => changed.has(path));
  };
  return readRecordsOrThrow(root)
    .filter(
      (fault) =>
        recordChanged(fault) ||
        changed.has(fault.patch) ||
        changed.has(fault.testFile) ||
        patched(fault),
    )
    .map(({ id }) => id);
}

function filesAt(root: string, head: string): ReadonlySet<string> {
  return new Set(
    gitOrThrow(root, ["ls-tree", "-r", "-z", "--name-only", head])
      .split("\0")
      .filter((path) => path !== ""),
  );
}

function faultedFilesAt(root: string, head: string): ReadonlySet<string> {
  const files = filesAt(root, head);
  const recordFiles = [...files].filter((path) =>
    path.startsWith(`${faultRecordsFolder}/`),
  );
  const records = blobsAt(root, head, recordFiles);
  const faults = readRecordsOrThrow("", {
    exists: (path) =>
      files.has(path) || [...files].some((file) => file.startsWith(`${path}/`)),
    listFolder: () =>
      recordFiles.map((path) => path.slice(faultRecordsFolder.length + 1)),
    readText: (path) => records.get(path) ?? "",
  });
  const patches = blobsAt(
    root,
    head,
    faults.map(({ patch }) => patch),
  );
  return new Set(
    [...patches.values()].flatMap((text) =>
      hunksOf(text).map(({ path }) => path),
    ),
  );
}

export async function refusalsWithoutFault(
  root: string,
  base: string,
  head = "HEAD",
): Promise<readonly RefusalWithoutFault[]> {
  const from = forkPoint(root, base, head);
  const diff = gitOrThrow(root, [
    "diff",
    "--no-renames",
    "--no-color",
    "-U0",
    from,
    head,
  ]);
  const atHead = sourceAt(root, head);
  return await refusalsWithoutFaultIn({
    diff,
    read: (path) => atHead.read(path),
    faulted: () => faultedFilesAt(root, head),
  });
}
