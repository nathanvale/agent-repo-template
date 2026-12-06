import { git, gitOrThrow, sourceAt } from "./git.ts";
import { hunksOf, patchText, place } from "./patch.ts";
import { type Fault, readRecordsOrThrow, recordFilePath } from "./records.ts";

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
        changed.has(recordFilePath(fault.id)) ||
        changed.has(fault.patch) ||
        changed.has(fault.testFile) ||
        patched(fault).some((path) => changed.has(path)),
    )
    .map(({ id }) => id);
}
