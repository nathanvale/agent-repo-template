import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markedBlockProblems } from "./marked-block.ts";

export const standardsBlockName = "agent-repo-template-coding-standards";
const standardsFile = "CODING_STANDARDS.md";
const templateFile = ".template.json";
const recordedField = "codingStandardsBlockSha256";

function recordedSha256(root: string): string {
  const parsed: unknown = JSON.parse(
    readFileSync(join(root, templateFile), "utf8"),
  );
  const recorded: unknown =
    typeof parsed === "object" && parsed !== null
      ? new Map(Object.entries(parsed)).get(recordedField)
      : undefined;
  if (typeof recorded !== "string")
    throw new Error(
      `${templateFile} has no "${recordedField}" string. Repair: restore the field, or run the Template upgrade.`,
    );
  return recorded;
}

function standardsBlockProblems(root: string): string[] {
  return markedBlockProblems(
    readFileSync(join(root, standardsFile), "utf8"),
    standardsBlockName,
    recordedSha256(root),
  ).map((problem) => `${standardsFile}: ${problem}`);
}

if (import.meta.main) {
  try {
    const problems = standardsBlockProblems(join(import.meta.dir, ".."));
    process.stderr.write(problems.map((problem) => `${problem}\n`).join(""));
    process.exitCode = problems.length > 0 ? 1 : 0;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${standardsFile}: ${reason}\n`);
    process.exitCode = 2;
  }
}
