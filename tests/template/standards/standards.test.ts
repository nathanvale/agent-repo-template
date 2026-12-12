import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testFolder } from "../../support/test-folder.ts";
import {
  startBlockMarker,
  endMarker,
  markedBlockOf,
  markedBlockProblems,
} from "../../../scripts/marked-block.ts";
import {
  blockProblems,
  leftOutChecks,
  readRecordedBlock,
  recordedBlockFile,
  ruleIdsOf,
  standardsBlockName,
} from "./standards-block.ts";

const root = join(import.meta.dir, "../../..");
const file = "CODING_STANDARDS.md";
const recorded = readRecordedBlock(
  readFileSync(join(root, recordedBlockFile), "utf8"),
);

test("the template's block matches its record, keeps every recorded rule and names only checks that exist", () => {
  expect(blockProblems(root, file, recorded)).toEqual([]);
});

test("a hand edit inside the template's block is refused, and an edit outside it passes", () => {
  const text = readFileSync(join(root, file), "utf8");
  const edited = text.replace("| T1 ", "| T1 (edited) ");
  expect(
    markedBlockProblems(edited, standardsBlockName, recorded.sha256),
  ).toEqual([
    `The ${standardsBlockName} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.`,
  ]);
  expect(
    markedBlockProblems(
      `# Own rules\n\n${text}\nMore.\n`,
      standardsBlockName,
      recorded.sha256,
    ),
  ).toEqual([]);
});

test("the block has the three judgement rules, no rule a gate restates, and its checks line names four checks", () => {
  const block = markedBlockOf(
    readFileSync(join(root, file), "utf8"),
    standardsBlockName,
  );
  expect(ruleIdsOf(block)).toEqual(["T1", "T5", "T6"]);
  expect(block).not.toContain("| hard ");
  expect(leftOutChecks(block)).toHaveLength(4);
});

const wrap = (body: string) =>
  `${startBlockMarker(standardsBlockName)}\n${body}\n${endMarker(standardsBlockName)}\n`;
const line = "The checks that enforce them: the Names check.";

test.each([
  [
    "a rule ID that appears twice",
    `| T1 | a |\n| T1 | b |\n| T2 | c |\n${line}\n`,
    "rule T1 appears twice",
  ],
  [
    "a recorded rule the block dropped",
    `| T1 | a |\n${line}\n`,
    "rule T2 is recorded and the block no longer has it",
  ],
  [
    "a guide link to a heading the block lacks",
    `| T1 | a |\n| T2 | b |\n[g](#t9)\n${line}\n`,
    "link #t9 names no heading",
  ],
  [
    "a guide link to a missing file",
    `| T1 | a |\n| T2 | b |\n[g](gone.md)\n${line}\n`,
    "link gone.md points to a path that does not exist",
  ],
  [
    "a check the record does not list",
    `| T1 | a |\n| T2 | b |\nThe checks that enforce them: the Names check, the mystery check.\n`,
    'names the check "the mystery check"',
  ],
])("%s is refused", (_kind, body, message) => {
  const folder = testFolder("standards-");
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, file), wrap(body));
    const problems = blockProblems(folder, file, {
      sha256: "x",
      ruleIds: ["T1", "T2"],
      checks: [{ name: "the Names check", awaited: "ticket" }],
    });
    expect(problems.join("\n")).toContain(message);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

const ownerWordingFiles = [
  "scripts/plain-words.ts",
  "generated-repository/changeset/README.md",
  "config/template-rules.mjs",
  "GLOSSARY.md",
  "docs/agents/pull-requests.md",
  "tests/support/lint-comment-cases.ts",
] as const;

test("GLOSSARY.md Language section says for the repository owner's decision", () => {
  const text = readFileSync(join(root, "GLOSSARY.md"), "utf8");
  const languageSection =
    text
      .split(/^## /m)
      .find((part) => part.startsWith("Language\n"))
      ?.split(/^### /m)[0] ?? "";
  expect(languageSection).toContain("for the repository owner's decision");
  expect(languageSection).not.toContain("for Nathan's decision");
});

test("none of the repository-owner wording files contains Nathan outside a repository address or the package scope", () => {
  const repositoryAddress =
    /(?:(?:https?:\/\/github\.com\/|github:)?nathanvale\/[^\s"'`)\]]+|@nathanvale\b)/gi;
  const sharedToolWordsHeading = "\n### Shared tool words\n";
  const qualifierHeading = "\n## Words that need a qualifier\n";
  const hits: string[] = [];
  for (const file of ownerWordingFiles) {
    const raw = readFileSync(join(root, file), "utf8");
    let text = raw;
    if (file === "GLOSSARY.md") {
      const sharedStart = raw.indexOf(sharedToolWordsHeading);
      const sharedEnd = raw.indexOf(qualifierHeading, sharedStart);
      expect(sharedStart).toBeGreaterThan(-1);
      expect(sharedEnd).toBeGreaterThan(sharedStart);
      text = `${raw.slice(0, sharedStart)}${raw.slice(sharedEnd)}`;
    }
    if (/nathan/i.test(text.replace(repositoryAddress, ""))) hits.push(file);
  }
  expect(hits).toEqual([]);
});
