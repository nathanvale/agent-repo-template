import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  refusalDocsUrl,
  refusalOf,
} from "../../../generated-repository/scripts/refusal-entry.ts";
import {
  proseProblemsIn,
  proseVocabularyList,
} from "../../../generated-repository/scripts/prose-gate.ts";
import {
  nameProblems,
  nearestFolder,
  readGlossary,
  termUseProblems,
} from "../../../scripts/glossary.ts";
import {
  testAreaPlacementRefusal,
  workspacePlacementProblems,
} from "../../../scripts/repository-glossary.ts";
import { avoidProblem, usePattern } from "../../../scripts/surface-match.ts";
import { reportCommitLabels } from "../../../src/commits/commits.ts";
import { formatLabelRefusal } from "../../../src/commits/labels.ts";
import { generatedRepositoryOnce } from "../../support/generated-lint.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  runFromDeletedFolder,
  runWithUnreadableArguments,
} from "../../support/refusal-entry-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const root = join(import.meta.dir, "../../..");
const refusalDocsBase =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/";
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function ownFolder(prefix: string): string {
  const folder = testFolder(prefix);
  folders.push(folder);
  return folder;
}

function headingSlug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

function docsLinksIn(text: string): string[] {
  return [...text.matchAll(/\((https:\/\/[^)\s]+)\)/g)].map(
    ([, url = ""]) => url,
  );
}

function assertValidRefusalOutput(label: string, output: string): void {
  const links = docsLinksIn(output);
  expect(
    links.length,
    `${label} printed no docs link:\n${output}`,
  ).toBeGreaterThan(0);
  for (const line of output.split("\n")) {
    if (line.includes("Repair:")) {
      expect(
        docsLinksIn(line).length,
        `${label} printed a Repair: line without a docs link: ${line}`,
      ).toBeGreaterThan(0);
    }
  }
  for (const url of links) {
    expect(
      url.startsWith(refusalDocsBase),
      `${label} link ${url} does not start with ${refusalDocsBase}`,
    ).toBe(true);
    const rest = url.slice(refusalDocsBase.length);
    const [pageFile = "", fragment] = rest.split("#");
    const pagePath = join(root, "docs/refusals", pageFile);
    expect(
      existsSync(pagePath),
      `${label} linked missing page ${pagePath}`,
    ).toBe(true);
    if (fragment !== undefined) {
      const content = readFileSync(pagePath, "utf8");
      const headings = new Set(
        [...content.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map(([, heading = ""]) =>
          headingSlug(heading),
        ),
      );
      expect(
        headings.has(fragment),
        `${label} linked missing heading #${fragment} in ${pagePath}`,
      ).toBe(true);
    }
  }
}

const generated = generatedRepositoryOnce("refusal-docs-gen-");

const templateDeletedFolderEntries = [
  "generated-repository/scripts/check-fallow.ts",
  "generated-repository/scripts/check-fallow-gate.ts",
  "generated-repository/scripts/check-recorded-health-sizes.ts",
  "generated-repository/scripts/check-test-only-exports.ts",
  "generated-repository/scripts/rewrites/expect-messages.ts",
  "scripts/check-names.ts",
  "scripts/check-toolchain.ts",
  "scripts/test-run.ts",
] as const;

test.each(templateDeletedFolderEntries)(
  "%s prints a valid refusal docs link when its working folder is gone",
  async (entry) => {
    const ran = await runFromDeletedFolder(join(root, entry));
    expect(ran.exit, ran.stderr).not.toBe(0);
    assertValidRefusalOutput(entry, ran.stderr);
  },
  processWatchdog(2),
);

const generatedDeletedFolderEntries = [
  "scripts/build-bundles.ts",
  "scripts/check-commit-labels.ts",
  "scripts/check-gated-paths.ts",
  "scripts/check-template-owned-paths.ts",
  "scripts/check-test-counts.ts",
] as const;

test.each(generatedDeletedFolderEntries)(
  "generated %s prints a valid refusal docs link when its working folder is gone",
  async (entry) => {
    const repo = await generated();
    const ran = await runFromDeletedFolder(join(repo, entry));
    expect(ran.exit, ran.stderr).not.toBe(0);
    assertValidRefusalOutput(`generated ${entry}`, ran.stderr);
  },
  180_000,
);

test("generated scripts/repo-settings.ts prints a valid refusal docs link when its arguments throw", async () => {
  const repo = await generated();
  const ran = await runWithUnreadableArguments(
    join(repo, "scripts/repo-settings.ts"),
  );
  expect(ran.exit, ran.stderr).not.toBe(0);
  assertValidRefusalOutput("generated scripts/repo-settings.ts", ran.stderr);
}, 180_000);

const unreadableArgEntries = [
  "scripts/check-file-size.ts",
  "scripts/check-standards-block.ts",
  "scripts/template-upgrade-gate.ts",
  "src/bootstrap/bootstrap.ts",
  "src/cli-inventory/cli-inventory.ts",
  "src/template-upgrade/template-upgrade.ts",
  "src/toolchain/toolchain.ts",
] as const;

test.each(unreadableArgEntries)(
  "%s prints a valid refusal docs link when its arguments throw",
  async (entry) => {
    const ran = await runWithUnreadableArguments(join(root, entry));
    expect(ran.exit, ran.stderr).not.toBe(0);
    assertValidRefusalOutput(entry, ran.stderr);
  },
  processWatchdog(2),
);

test("formatLabelRefusal and reportCommitLabels formatted refusals carry Repair and a valid docs link", () => {
  const formatted = formatLabelRefusal({
    sha: "abc1234567890",
    short: "abc1234",
    subject: "test: touch source",
    label: "test",
    paths: ["src/index.ts"],
    nonTestPaths: ["src/index.ts"],
  });
  assertValidRefusalOutput("formatLabelRefusal", formatted);

  const repo = ownFolder("refusal-docs-commit-labels-");
  git(repo, "init", "--quiet");
  git(repo, "config", "user.email", "test@example.test");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, "README.md"), "# Fixture\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "--quiet", "-m", "chore: initial");
  writeFileSync(join(repo, "src.ts"), "export const value = 1;\n");
  git(repo, "add", "src.ts");
  git(repo, "commit", "--quiet", "-m", "test: change source");
  const report = reportCommitLabels({
    root: repo,
    base: "HEAD~1",
    head: "HEAD",
    title: undefined,
    messageFile: undefined,
    environment: process.env,
  });
  expect(report.causeCode, report.message).toBe("DOMAIN_COMMIT_LABELS_BROKEN");
  assertValidRefusalOutput("reportCommitLabels", report.message);
});

test("Names check, prose gate, placement, and moved-paths formatters carry valid docs links", async () => {
  const glossary = readGlossary(`# Fixture glossary

**Recorded hit**:
A listed violation.
_Avoid_: allowlist; hint (for a warning)

_Qualify_: host
`);
  const movedPathsModule = join(root, "src/template-upgrade/moved-paths.ts");
  const movedRun = await spawnBounded(
    [
      process.execPath,
      "-e",
      `import { formatMovedPathReadersSection } from ${JSON.stringify(movedPathsModule)};
for (const line of formatMovedPathReadersSection([{
  path: "scripts/custom.ts",
  line: 4,
  oldPath: "old-hits.json",
  newPath: "recorded-hits/new-hits.json",
  repair: "read the new path recorded-hits/new-hits.json",
}])) console.log(line);`,
    ],
    { cwd: root },
  );
  expect(movedRun.exit, movedRun.stderr).toBe(0);
  const movedLines = movedRun.stdout
    .split("\n")
    .filter((line) => line.includes("Repair:"));
  const lines = [
    ...nameProblems(["src/allowlist.ts", "hosts"], glossary, [
      { path: "src/gone.ts", word: "host", reason: "stale" },
    ]),
    ...termUseProblems(
      glossary,
      ["nothing"],
      [{ term: "Missing", reason: "stale", ticket: "T-1" }],
    ),
    ...workspacePlacementProblems(
      ["packages/app"],
      ["src/loose.ts", "tests/loose.test.ts"],
    ),
    testAreaPlacementRefusal({
      name: "tests/stray.test.ts",
      places: "tests/template",
    }),
    ...proseProblemsIn(
      [{ path: "docs/note.md", text: "Use allowlist and hint here.\n" }],
      glossary,
      [{ path: "docs/gone.md", word: "allowlist" }],
      {
        patternOf: usePattern,
        nearestFolderOf: (path) => nearestFolder(path, glossary),
        formatAvoid: (source, terms) => avoidProblem(source, terms, "replace"),
        recordedFile: proseVocabularyList.file,
        includeStale: true,
        includeWarnings: true,
      },
    ).refusals,
    ...proseProblemsIn(
      [{ path: "docs/note.md", text: "Use hint here.\n" }],
      glossary,
      [],
      {
        patternOf: usePattern,
        nearestFolderOf: (path) => nearestFolder(path, glossary),
        formatAvoid: (source, terms) => avoidProblem(source, terms, "replace"),
        recordedFile: proseVocabularyList.file,
        includeWarnings: true,
      },
    ).warnings,
    ...movedLines,
  ];
  expect(lines.length).toBeGreaterThanOrEqual(10);
  for (const line of lines) assertValidRefusalOutput("formatter", line);
});

test("refusalOf with causeWithRepair as-is still appends the docs link", () => {
  const docs = refusalDocsUrl({ page: "check-names" });
  const line = refusalOf(new Error("x broke. Repair: do y."), {
    check: "check:names",
    repair: "rerun check:names.",
    docs,
    causeWithRepair: "as-is",
  });
  expect(String(line)).toBe(`x broke. Repair: do y. (${docs})`);
  assertValidRefusalOutput("refusalOf as-is", line);
});

test(
  "EntryRefusal without docs fails TypeScript compilation",
  async () => {
    const folder = ownFolder("refusal-docs-typecheck-");
    const probe = join(folder, "missing-docs.ts");
    const entryPath = join(
      root,
      "generated-repository/scripts/refusal-entry.ts",
    );
    writeFileSync(
      probe,
      `import { type EntryRefusal, runEntry } from ${JSON.stringify(entryPath)};
const bad: EntryRefusal = { check: "probe", repair: "rerun probe." };
void runEntry(bad, () => 0);
`,
    );
    const ran = await spawnBounded(
      [
        join(root, "node_modules/.bin/tsc"),
        "--noEmit",
        "--ignoreConfig",
        "--strict",
        "--target",
        "ESNext",
        "--module",
        "ESNext",
        "--moduleResolution",
        "bundler",
        "--allowImportingTsExtensions",
        "--types",
        "bun",
        probe,
      ],
      { cwd: root },
    );
    const output = `${ran.stdout}\n${ran.stderr}`;
    expect(ran.exit, output).not.toBe(0);
    expect(output).toContain("TS2741");
    expect(output).toContain("Property 'docs' is missing");
  },
  processWatchdog(2),
);
