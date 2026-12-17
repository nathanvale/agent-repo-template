import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ESLint, type Linter } from "eslint";
import templateRules from "../../../config/template-rules.mjs";
import { syntaxLintRuleHits } from "../../support/template-lint.ts";
import { testFolder } from "../../support/test-folder.ts";

const REPOSITORY = join(import.meta.dir, "../../..");
const RULE_ID = "repository/no-loose-source-with-subjects";
const created: string[] = [];

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

async function makeWorkspace(): Promise<string> {
  const root = testFolder("loose-source-rule-");
  created.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  return root;
}

function createLinter(
  cwd: string,
  ruleEntry: Linter.RuleEntry = "error",
): ESLint {
  const configuredEntry: Linter.RuleEntry =
    ruleEntry === "error" ? ["error", { rootDir: cwd }] : ruleEntry;
  return new ESLint({
    cwd,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        plugins: { repository: templateRules },
        rules: { [RULE_ID]: configuredEntry },
      },
    ],
  });
}

async function lintRuleMessages(
  cwd: string,
  filePath: string,
  ruleEntry: Linter.RuleEntry = "error",
) {
  const linter = createLinter(cwd, ruleEntry);
  const [result] = await linter.lintFiles([filePath]);
  return (result?.messages ?? []).filter((item) => item.ruleId === RULE_ID);
}

test("refuses a loose file in src/ when a Subject folder exists, naming the file and Repair", async () => {
  const root = await makeWorkspace();
  await mkdir(join(root, "src/alpha"), { recursive: true });
  const loosePath = join(root, "src/new-thing.ts");
  await writeFile(loosePath, "export const value = 1;\n");

  const found = await lintRuleMessages(root, loosePath);
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain("new-thing.ts");
  expect(found[0]?.message).toContain("Repair:");
});

test.each(["cli.ts", "commands.ts"])(
  "exempts %s at src/ root by default even when Subject folders exist",
  async (fileName) => {
    const root = await makeWorkspace();
    await mkdir(join(root, "src/alpha"), { recursive: true });
    const entryPath = join(root, "src", fileName);
    await writeFile(entryPath, "export const entry = true;\n");

    expect(await lintRuleMessages(root, entryPath)).toEqual([]);
  },
);

test("generated config refuses src/front-door-commands.ts beside a Subject folder while template config exempts it", async () => {
  const root = await makeWorkspace();
  await mkdir(join(root, "src/alpha"), { recursive: true });
  const frontDoorPath = join(root, "src/front-door-commands.ts");
  await writeFile(frontDoorPath, "export const commands = [];\n");

  const generatedConfigText = readFileSync(
    join(REPOSITORY, "generated-repository/settings/eslint.config.mjs"),
    "utf8",
  );
  expect(generatedConfigText).toContain(`"${RULE_ID}": "error",`);
  const generatedHits = await lintRuleMessages(root, frontDoorPath, "error");
  expect(generatedHits).toHaveLength(1);
  expect(generatedHits[0]?.message).toContain("front-door-commands.ts");
  expect(generatedHits[0]?.message).toContain(
    "only src/cli.ts and src/commands.ts stay",
  );

  expect(
    await syntaxLintRuleHits(
      RULE_ID,
      "src/front-door-commands.ts",
      "export const commands = [];\n",
    ),
  ).toEqual([]);

  const templateHits = await syntaxLintRuleHits(
    RULE_ID,
    "src/other.ts",
    "export const other = 1;\n",
  );
  expect(templateHits).toHaveLength(1);
  expect(templateHits[0]?.message).toContain(
    "only src/cli.ts, src/commands.ts and src/front-door-commands.ts stay",
  );
});

test("allows loose files in src/ when no Subject folder exists", async () => {
  const root = await makeWorkspace();
  const loosePath = join(root, "src/helper.ts");
  await writeFile(loosePath, "export const helper = true;\n");

  expect(await lintRuleMessages(root, loosePath)).toEqual([]);
});

test("ignores dotfolders under src/ when checking for Subject folders", async () => {
  const root = await makeWorkspace();
  await mkdir(join(root, "src/.hidden"), { recursive: true });
  const loosePath = join(root, "src/helper.ts");
  await writeFile(loosePath, "export const helper = true;\n");

  expect(await lintRuleMessages(root, loosePath)).toEqual([]);
});

test("allows files inside a Subject folder and outside src/", async () => {
  const root = await makeWorkspace();
  await mkdir(join(root, "src/alpha"), { recursive: true });
  await mkdir(join(root, "scripts"), { recursive: true });
  const insideSubject = join(root, "src/alpha/helper.ts");
  const outsideSrc = join(root, "scripts/helper.ts");
  await writeFile(insideSubject, "export const inside = true;\n");
  await writeFile(outsideSrc, "export const outside = true;\n");

  expect(await lintRuleMessages(root, insideSubject)).toEqual([]);
  expect(await lintRuleMessages(root, outsideSrc)).toEqual([]);
});

test("property: every generated non-exempt file directly in src/ fails with looseSource naming it", async () => {
  const root = await makeWorkspace();
  await mkdir(join(root, "src/subject-a"), { recursive: true });
  const names = Array.from(
    { length: 12 },
    (_, index) => `loose-item-${index}.ts`,
  );
  const paths = await Promise.all(
    names.map(async (name) => {
      const target = join(root, "src", name);
      await writeFile(target, `export const item = ${JSON.stringify(name)};\n`);
      return target;
    }),
  );

  const linter = createLinter(root);
  const results = await linter.lintFiles(paths);
  expect(results).toHaveLength(names.length);
  for (let index = 0; index < names.length; index += 1) {
    const name = names[index];
    const hits = (results[index]?.messages ?? []).filter(
      (item) => item.ruleId === RULE_ID,
    );
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toContain(name ?? "");
    expect(hits[0]?.message).toContain("Repair:");
  }
});

test("resolves src/ relative to the repository config even when ESLint runs with cwd inside a subdirectory", async () => {
  const linter = new ESLint({
    cwd: join(REPOSITORY, "src"),
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        plugins: { repository: templateRules },
        rules: { [RULE_ID]: "error" },
      },
    ],
  });
  const [result] = await linter.lintText("export const loose = 1;\n", {
    filePath: join(REPOSITORY, "src/subdir-cwd-probe.ts"),
  });
  const found = (result?.messages ?? []).filter(
    (item) => item.ruleId === RULE_ID,
  );
  expect(found).toHaveLength(1);
  expect(found[0]?.message).toContain("subdir-cwd-probe.ts");
  expect(found[0]?.message).toContain("Repair:");
});
