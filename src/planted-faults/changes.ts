import { git, gitOrThrow, sourceAt } from "./git.ts";
import { hunksOf, patchText, place } from "./patch.ts";
import {
  type Fault,
  faultRecordsPath as recordsPath,
  readRecords,
} from "./records.ts";

const recordFields = [
  "id",
  "patch",
  "testFile",
  "title",
  "source",
  "removesBound",
] as const;

function recordKey(entry: unknown): string {
  const own = new Map<string, unknown>(
    typeof entry === "object" && entry !== null ? Object.entries(entry) : [],
  );
  return JSON.stringify(recordFields.map((name) => own.get(name)));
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
  const recordsChanged = changed.has(recordsPath);
  const before = recordsChanged
    ? git(root, ["show", `${base}:${recordsPath}`])
    : undefined;
  const earlier: unknown = before?.ok ? JSON.parse(before.stdout) : [];
  const recordedBefore = new Set(
    (Array.isArray(earlier) ? earlier : []).map(recordKey),
  );
  const recordChanged = (fault: Fault): boolean =>
    recordsChanged && !recordedBefore.has(recordKey(fault));
  const atBase = sourceAt(root, base);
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
  return readRecords(root)
    .filter(
      (fault) =>
        recordChanged(fault) ||
        changed.has(fault.patch) ||
        changed.has(fault.testFile) ||
        patched(fault).some((path) => changed.has(path)),
    )
    .map(({ id }) => id);
}
