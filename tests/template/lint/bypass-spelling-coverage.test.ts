import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runNamesCheck } from "../../../scripts/check-names.ts";
import {
  publicSurfaceFile,
  workspacePackageProblems,
} from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import {
  judge,
  testBody,
  testFile,
  unchanged,
} from "../../support/move-unchanged-fixture.ts";
import {
  messages,
  root,
  ruleHits,
  syntaxLintRuleHits,
} from "../../support/template-lint.ts";
import { namesCheckFixture, put } from "../names-check/names-check-fixture.ts";
import {
  allRuleBypassRows,
  bypassCategories,
  coreRuleBypassRows,
  matcherBypassRows,
  ruleBypassRows,
  type BypassCell,
  type BypassRow,
} from "./bypass-spellings.ts";

setDefaultTimeout(60_000);

const { emptyRepository } = namesCheckFixture();

const pendingFile = "recorded-hits/bypass-rows-pending.json";
const vagueReasons = new Set(["n/a", "na", "none", "not needed", "not used"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function loadEslintConfig(): Promise<readonly unknown[]> {
  const loaded: unknown = await import(join(root, "eslint.config.mjs"));
  if (!isRecord(loaded) || !Array.isArray(loaded.default))
    throw new Error("eslint.config.mjs did not export a flat config array.");
  return loaded.default.map((item: unknown) => item);
}

function pluginRuleIds(entry: unknown): string[] {
  if (!isRecord(entry) || !isRecord(entry.plugins)) return [];
  return Object.entries(entry.plugins).flatMap(([pluginName, plugin]) => {
    if (
      (pluginName !== "repository" && pluginName !== "anti-slop") ||
      !isRecord(plugin) ||
      !isRecord(plugin.rules)
    )
      return [];
    return Object.keys(plugin.rules).map(
      (ruleName) => `${pluginName}/${ruleName}`,
    );
  });
}

async function registeredCustomRules(): Promise<string[]> {
  const entries = await loadEslintConfig();
  return [...new Set(entries.flatMap(pluginRuleIds))].sort();
}

function pendingRulesFromDisk(): string[] {
  const parsed: unknown = JSON.parse(
    readFileSync(join(root, pendingFile), "utf8"),
  );
  if (!isRecord(parsed) || !Array.isArray(parsed.rules))
    throw new Error(`${pendingFile} has no rules array.`);
  return parsed.rules.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.rule !== "string")
      throw new Error(`${pendingFile} has a malformed rule entry.`);
    return entry.rule;
  });
}

function cellProblems(
  ruleId: string,
  category: string,
  cell: BypassCell | undefined,
): string[] {
  if (cell === undefined)
    return [`${ruleId} is missing category "${category}".`];
  if ("notApplicable" in cell) {
    const trimmed = cell.notApplicable.trim();
    if (trimmed.length < 15 || vagueReasons.has(trimmed.toLowerCase()))
      return [
        `${ruleId} (${category}) has an empty or vague notApplicable reason: ${JSON.stringify(cell.notApplicable)}.`,
      ];
    return [];
  }
  if ("knownGap" in cell) {
    if (cell.knownGap.sample.trim() === "" || cell.knownGap.owner.trim() === "")
      return [`${ruleId} (${category}) has an incomplete knownGap.`];
    return [];
  }
  return cell.samples.length === 0
    ? [`${ruleId} (${category}) has no invalid samples.`]
    : [];
}

function rowCoverageProblems(rows: readonly BypassRow[]): {
  readonly problems: string[];
  readonly byRule: ReadonlyMap<string, BypassRow>;
} {
  const problems: string[] = [];
  const byRule = new Map<string, BypassRow>();
  for (const row of rows) {
    if (byRule.has(row.ruleId))
      problems.push(
        `${row.ruleId} appears more than once in bypass-spellings.ts.`,
      );
    byRule.set(row.ruleId, row);
    for (const category of bypassCategories)
      problems.push(...cellProblems(row.ruleId, category, row.cells[category]));
  }
  return { problems, byRule };
}

function bypassCoverageProblems(
  registered: readonly string[],
  rows: readonly BypassRow[],
  pending: readonly string[],
): string[] {
  const { problems, byRule } = rowCoverageProblems(rows);
  const pendingSet = new Set(pending);
  const registeredSet = new Set(registered);
  for (const ruleId of registered) {
    const hasRow = byRule.has(ruleId);
    const isPending = pendingSet.has(ruleId);
    if (!hasRow && !isPending)
      problems.push(
        `${ruleId} has no bypass-spelling row (missing categories: ${bypassCategories.join(", ")}).`,
      );
    if (hasRow && isPending)
      problems.push(
        `${ruleId} has a full row in bypass-spellings.ts and must be removed from ${pendingFile}.`,
      );
  }
  for (const ruleId of pending)
    if (!registeredSet.has(ruleId))
      problems.push(
        `${ruleId} in ${pendingFile} is not a registered custom rule in eslint.config.mjs.`,
      );
  return problems;
}

test("every registered custom rule has a complete bypass-spelling row or a pending entry, and every core row is complete", async () => {
  expect(
    bypassCoverageProblems(
      await registeredCustomRules(),
      ruleBypassRows,
      pendingRulesFromDisk(),
    ),
  ).toEqual([]);
  for (const row of coreRuleBypassRows)
    for (const category of bypassCategories)
      expect(cellProblems(row.ruleId, category, row.cells[category])).toEqual(
        [],
      );
});

test("adding a new local rule without a row fails coverage naming the rule and its missing categories", async () => {
  const synthetic = [
    ...(await registeredCustomRules()),
    "repository/untested-new-rule",
  ];
  const found = bypassCoverageProblems(
    synthetic,
    ruleBypassRows,
    pendingRulesFromDisk(),
  );
  expect(found).toHaveLength(1);
  expect(found[0]).toContain("repository/untested-new-rule");
  for (const category of bypassCategories) expect(found[0]).toContain(category);
});

test("deleting a category or giving a vague notApplicable reason fails coverage", () => {
  const [first] = ruleBypassRows;
  expect(first).toBeDefined();
  if (first === undefined) return;
  const incomplete: BypassRow = {
    ...first,
    cells: {
      ...first.cells,
      bracketAccess: { notApplicable: "not needed" },
    },
  };
  const found = bypassCoverageProblems([first.ruleId], [incomplete], []);
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(first.ruleId);
  expect(found[0]).toContain("bracketAccess");
});

test("ruleHits filters strictly by rule id so another rule refusing a sample cannot hide a hole", async () => {
  const sample = "export const read = () => process.exit(1);\n";
  const all = await messages("src/setup/setup.ts", sample);
  expect(
    all.some(({ ruleId }) => ruleId === "repository/process-runner-only"),
  ).toBe(false);
  const glueSample = "const p = process;\np.exit(1);\n";
  const allGlue = await messages("src/setup/setup.ts", glueSample);
  expect(
    allGlue.some(({ ruleId }) => ruleId === "repository/process-runner-only"),
  ).toBe(true);
  expect(
    await ruleHits(
      "repository/no-host-path-literal",
      "src/setup/setup.ts",
      glueSample,
    ),
  ).toEqual([]);
});

async function sampleMiss(
  row: BypassRow,
  category: string,
  sample: string | { readonly code: string; readonly filePath?: string },
): Promise<string | undefined> {
  const code = typeof sample === "string" ? sample : sample.code;
  const filePath =
    typeof sample === "string"
      ? row.filePath
      : (sample.filePath ?? row.filePath);
  const found = row.syntaxOnly
    ? await syntaxLintRuleHits(row.ruleId, filePath, code)
    : await ruleHits(row.ruleId, filePath, code);
  return found.length === 0
    ? `${row.ruleId} [${category}] missed:\n${code}`
    : undefined;
}

async function rowSampleMisses(row: BypassRow): Promise<string[]> {
  const misses: string[] = [];
  for (const category of bypassCategories) {
    const cell = row.cells[category];
    if (!("samples" in cell)) continue;
    for (const sample of cell.samples) {
      const miss = await sampleMiss(row, category, sample);
      if (miss !== undefined) misses.push(miss);
    }
  }
  return misses;
}

test("every invalid sample in the bypass-spelling table is refused by its own rule id", async () => {
  const failures: string[] = [];
  for (const row of allRuleBypassRows)
    failures.push(...(await rowSampleMisses(row)));
  expect(failures).toEqual([]);
});

async function rowClosedKnownGaps(row: BypassRow): Promise<string[]> {
  const closed: string[] = [];
  for (const category of bypassCategories) {
    if (category === "configExemption") continue;
    const cell = row.cells[category];
    if (!("knownGap" in cell)) continue;
    const found = row.syntaxOnly
      ? await syntaxLintRuleHits(row.ruleId, row.filePath, cell.knownGap.sample)
      : await ruleHits(row.ruleId, row.filePath, cell.knownGap.sample);
    if (found.length > 0)
      closed.push(
        `${row.ruleId} [${category}] now refuses its knownGap sample; promote it to samples.`,
      );
  }
  return closed;
}

test("every non-config knownGap sample still produces zero hits so closed gaps are promoted to samples", async () => {
  const closed: string[] = [];
  for (const row of allRuleBypassRows)
    closed.push(...(await rowClosedKnownGaps(row)));
  expect(closed).toEqual([]);
});

function unexpectedOffInEntry(
  entry: unknown,
  gated: ReadonlySet<string>,
): string[] {
  if (!isRecord(entry) || !isRecord(entry.rules)) return [];
  const files = Array.isArray(entry.files) ? entry.files : [];
  return Object.entries(entry.rules).flatMap(([ruleId, setting]) => {
    if (!gated.has(ruleId)) return [];
    const severity: unknown = Array.isArray(setting) ? setting[0] : setting;
    if (severity !== "off" && severity !== 0) return [];
    const isExpected =
      ruleId === "anti-slop/no-module-mocking" &&
      files.length === 1 &&
      files[0] === "tests/support/quiet-test-output.ts";
    return isExpected ? [] : [`${ruleId} (${JSON.stringify(files)})`];
  });
}

test("eslint.config.mjs only turns a gated rule off for reason-carrying moduleMockingExemptions", async () => {
  const gated = new Set([
    ...(await registeredCustomRules()),
    ...coreRuleBypassRows.map(({ ruleId }) => ruleId),
  ]);
  const entries = await loadEslintConfig();
  expect(
    entries.flatMap((entry) => unexpectedOffInEntry(entry, gated)),
  ).toEqual([]);
});

test("matcher table covers all four template matchers and their bypass spellings pass", async () => {
  expect(matcherBypassRows.map(({ matcher }) => matcher)).toEqual([
    "src/source-layout/",
    "src/template-upgrade/hosted-check.ts",
    "scripts/check-names.ts",
    "scripts/public-surface.ts",
  ]);

  const dynamicBypass = await judge({
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: ['  import("../src/old.ts").then(() => expect(1).toBe(1));'],
        added: [
          '  import("../src/thing/thing.ts").then(() => expect(1).toBe(2));',
        ],
      },
    ],
  });
  expect(dynamicBypass).not.toEqual(unchanged);

  const multiLineImport = await judge({
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: ['import {\n  thing,\n} from "../src/old.ts";'],
        added: ['import {\n  thing,\n} from "../src/thing/thing.ts";'],
      },
    ],
  });
  expect(multiLineImport).toEqual(unchanged);

  const hostedCheckTest = join(
    root,
    "tests/template/template-upgrade/template-upgrade-hosted-check-steps.test.ts",
  );
  expect(existsSync(hostedCheckTest)).toBe(true);
  const hostedCheckSource = readFileSync(hostedCheckTest, "utf8");
  for (const token of ['" & "', '"; "', '" && "', '" || "', "--cwd"])
    expect(hostedCheckSource).toContain(token);

  const repo = emptyRepository();
  put(
    repo,
    "GLOSSARY.md",
    [
      "# Glossary",
      "",
      "**Gate**:",
      "A mechanical check.",
      "_Avoid_: guard",
      "",
    ].join("\n"),
  );
  put(repo, "names-plain-words.json", JSON.stringify({ words: [] }));
  put(repo, "recorded-hits/names-check.json", JSON.stringify({ hits: [] }));
  put(
    repo,
    "recorded-hits/prose-vocabulary.json",
    JSON.stringify({ hits: [] }),
  );
  put(repo, "recorded-hits/unused-terms.json", JSON.stringify({ terms: [] }));
  put(
    repo,
    "package.json",
    JSON.stringify({ name: "fixture", workspaces: ["packages/*"] }),
  );
  put(
    repo,
    "packages/demo/package.json",
    JSON.stringify({ name: "@fixture/demo" }),
  );
  put(repo, "packages/demo/a.ts", "export const a = 1;\n");
  put(repo, "packages/demo/b.ts", "export const b = 2;\n");
  put(
    repo,
    publicSurfaceFile,
    JSON.stringify({
      exports: ["packages/demo/a.ts"],
      consumedExports: [],
      importers: [],
    }),
  );
  git(repo, "add", ".");
  git(repo, "commit", "--quiet", "-m", "base");

  const surfaceProblems = workspacePackageProblems(repo, false);
  expect(surfaceProblems).toHaveLength(1);
  expect(surfaceProblems[0]).toContain("packages/demo/b.ts");

  put(repo, "docs/guard.md", "A guard checks names.\n");
  const env = (stdinText = "") => ({
    root: repo,
    cwd: repo,
    stdin: () => Promise.resolve(stdinText),
  });
  const given = await runNamesCheck(["docs/guard.md"], env());
  expect(given.code, given.stderr).toBe(1);
  expect(given.stderr).toContain("guard");
  const toolCall = await runNamesCheck(
    ["--tool-call"],
    env(
      JSON.stringify({
        tool_name: "Write",
        tool_input: {
          file_path: join(repo, "docs/guard.md"),
          content: "A guard checks names.\n",
        },
      }),
    ),
  );
  expect(toolCall.code, toolCall.stderr).toBe(1);
  expect(toolCall.stderr).toContain("guard");
  git(repo, "add", "docs/guard.md");
  const staged = await runNamesCheck(["--staged"], env());
  expect(staged.code, staged.stderr).toBe(1);
  expect(staged.stderr).toContain("guard");
  const against = await runNamesCheck(["--against", "HEAD"], env());
  expect(against.code, against.stderr).toBe(1);
  expect(against.stderr).toContain("guard");
});
