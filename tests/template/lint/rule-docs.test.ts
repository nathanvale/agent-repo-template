import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ESLint } from "eslint";
import agentLintFormat from "../../../config/agent-lint-format.mjs";
import { ruleDocsUrl } from "../../../config/rule-docs.mjs";
import { parseAgentEslintProblems } from "../../../src/template-upgrade/gates/lint-output.ts";

setDefaultTimeout(60_000);

const root = resolve(import.meta.dir, "../../..");
const configFolder = join(root, "config");
const docsFolder = "config/rule-docs";
const requiredHeadings = ["## Why", "## Bad", "## Good"];

const expectedCustomRules = [
  "decoder-owner",
  "entry-names-repair",
  "git-path-list-owner",
  "git-spawn-environment",
  "git-spawn-safety",
  "no-accumulating-spread",
  "no-chained-type-assertions",
  "no-collapsed-boolean-expect",
  "no-comments",
  "no-host-path-literal",
  "no-in-operator",
  "no-locale-compare",
  "no-loose-source-with-subjects",
  "no-lossy-buffer-text",
  "no-lossy-text-encoding",
  "no-module-mocking",
  "no-reduce-accumulator-copy",
  "no-swallowed-catch",
  "no-unknown-type-aliases",
  "no-whole-body-text",
  "no-widen-then-assert",
  "process-runner-only",
  "repair-through-refusal-line",
  "require-awaited-async-expect",
  "require-exit-code-message",
  "require-to-throw-message",
  "rooted-file-reads",
  "scripts-are-glue",
  "subject-interface-imports",
  "tests-no-only",
  "tests-no-sleep",
  "tests-skip-reason",
  "tests-stub-tools",
  "tests-use-bounded-runner",
  "tests-use-bounded-wait",
  "tests-use-test-folder",
];

type CustomRule = {
  readonly file: string;
  readonly name: string;
  readonly url: unknown;
};

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function ownValue(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

const readRuleMeta = `
const [folder, rootDir, ...files] = process.argv.slice(1);
const rows = [];
for (const file of files) {
  const loaded = await import(folder + "/" + file);
  for (const [name, rule] of Object.entries(loaded.default?.rules ?? {}))
    rows.push({ file: "config/" + file, name, url: rule?.meta?.docs?.url });
}
const rootConfig = (await import(rootDir + "/eslint.config.mjs")).default;
for (const entry of rootConfig) {
  const glue = entry?.plugins?.repository?.rules?.["scripts-are-glue"];
  if (glue && !rows.some((row) => row.name === "scripts-are-glue"))
    rows.push({ file: "eslint.config.mjs", name: "scripts-are-glue", url: glue?.meta?.docs?.url });
}
const generatedConfigText = await Bun.file(rootDir + "/generated-repository/settings/eslint.config.mjs").text();
if (generatedConfigText.includes('ruleDocsUrl("no-loose-source-with-subjects")')) {
  const { ruleDocsUrl } = await import(folder + "/rule-docs.mjs");
  rows.push({
    file: "generated-repository/settings/eslint.config.mjs",
    name: "no-loose-source-with-subjects",
    url: ruleDocsUrl("no-loose-source-with-subjects"),
  });
}
process.stdout.write(JSON.stringify(rows));
`;

function customRules(): readonly CustomRule[] {
  const files = readdirSync(configFolder)
    .filter((name) => name.endsWith(".mjs"))
    .toSorted(byCodeUnit);
  const ran = Bun.spawnSync(
    [process.execPath, "-e", readRuleMeta, configFolder, root, ...files],
    { stdout: "pipe", stderr: "pipe", timeout: 20_000 },
  );
  if (ran.exitCode !== 0)
    throw new Error(
      `Loading config/*.mjs failed: ${ran.stderr.toString().trim()}.`,
    );
  const rows: unknown = JSON.parse(ran.stdout.toString());
  if (!Array.isArray(rows))
    throw new Error("Loading config/*.mjs printed no rule list.");
  return rows.map((row: unknown) => ({
    file: String(ownValue(row, "file")),
    name: String(ownValue(row, "name")),
    url: ownValue(row, "url"),
  }));
}

function docsRefusal(rule: CustomRule): string | undefined {
  const page = `${docsFolder}/${rule.name}.md`;
  const expectedUrl = ruleDocsUrl(rule.name);
  if (rule.url !== expectedUrl)
    return `${rule.file} rule ${rule.name} has meta.docs.url ${JSON.stringify(rule.url)}. Repair: set meta.docs.url to "${expectedUrl}".`;
  const path = join(root, page);
  if (!existsSync(path))
    return `${rule.file} rule ${rule.name} points to ${page}, which does not exist. Repair: write ${page} with ${requiredHeadings.join(", ")} sections.`;
  const text = readFileSync(path, "utf8");
  const missing = requiredHeadings.filter(
    (heading) => !text.split("\n").includes(heading),
  );
  return missing.length === 0
    ? undefined
    : `${page} has no ${missing.join(", ")} section. Repair: add ${missing.join(", ")} to ${page}.`;
}

test("the custom rule list is the one this test expects, so no rule escapes the docs check", () => {
  const names = customRules()
    .map((rule) => rule.name)
    .toSorted(byCodeUnit);
  expect(names).toEqual(expectedCustomRules);
});

test("every custom ESLint rule has meta.docs.url pointing to its page with Why, Bad and Good sections", () => {
  const refusals = customRules().flatMap((rule) => {
    const refusal = docsRefusal(rule);
    return refusal === undefined ? [] : [refusal];
  });
  expect(refusals).toEqual([]);
});

test("every rule docs page belongs to a custom rule", () => {
  const pages = readdirSync(join(root, docsFolder))
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -".md".length))
    .toSorted(byCodeUnit);
  expect(pages).toEqual(expectedCustomRules);
});

test("docsRefusal refuses a custom rule with no docs page", () => {
  const missing = docsRefusal({
    file: "config/template-rules.mjs",
    name: "missing-rule-page",
    url: ruleDocsUrl("missing-rule-page"),
  });
  expect(missing).toContain("does not exist");
});

test("agentLintFormat prints one line per finding with its docs url and nothing on a pass", () => {
  const url = ruleDocsUrl("no-comments");
  const formatted = agentLintFormat(
    [
      {
        filePath: join(root, "src/example.ts"),
        messages: [
          {
            line: 4,
            ruleId: "repository/no-comments",
            message: "Remove the comment.\nUse a name.",
          },
          {
            line: 7,
            ruleId: null,
            message: "Parsing error: Unexpected token",
          },
          {
            line: 9,
            ruleId: "custom/no-meta",
            message: "Missing metadata finding.",
          },
        ],
      },
    ],
    {
      cwd: root,
      rulesMeta: {
        "repository/no-comments": { docs: { url } },
      },
    },
  );
  const fallbackUrl = "https://eslint.org/docs/latest/rules/";
  expect(formatted).toBe(
    [
      `src/example.ts:4 repository/no-comments Remove the comment. Use a name. (${url})`,
      `src/example.ts:7 parse-error Parsing error: Unexpected token (${fallbackUrl})`,
      `src/example.ts:9 custom/no-meta Missing metadata finding. (${fallbackUrl})`,
    ].join("\n"),
  );
  expect(
    parseAgentEslintProblems(
      [
        "$ eslint . --max-warnings 0",
        `src/example.ts:4 repository/no-comments Remove the comment. (${url})`,
        "src/commands:old.ts:12 repository/no-comments Remove the comment.",
        'error: script "lint" exited with code 1',
      ].join("\n"),
      (file) => file,
    ),
  ).toEqual([
    {
      gate: "lint",
      code: "repository/no-comments",
      path: "src/example.ts",
      message: `line 4: Remove the comment. (${url})`,
    },
    {
      gate: "lint",
      code: "repository/no-comments",
      path: "src/commands:old.ts",
      message: "line 12: Remove the comment.",
    },
  ]);
  expect(
    agentLintFormat([{ filePath: join(root, "src/ok.ts"), messages: [] }], {
      cwd: root,
      rulesMeta: {},
    }),
  ).toBe("");
});

const restrictedReaders = [
  "yaml",
  "js-yaml",
  "smol-toml",
  "@iarna/toml",
  "toml",
  "jsonc-parser",
  "json5",
  "strip-json-comments",
];
const builtInReaderMessage =
  "Use Bun's built-in reader: Bun.YAML, Bun.TOML or Bun.JSONC. Repair: remove this third-party parser import and use Bun.YAML, Bun.TOML or Bun.JSONC.";

test("lint refuses external YAML, TOML and JSONC readers and allows Bun's built-in readers", async () => {
  const eslint = new ESLint({ cwd: root });
  for (const pkg of restrictedReaders) {
    const [result] = await eslint.lintText(
      `import reader from "${pkg}";\nexport const read = reader;\n`,
      { filePath: join(root, "plant-bun-readers.mjs") },
    );
    expect(
      (result?.messages ?? []).map((message) => ({
        ruleId: message.ruleId,
        message: message.message,
      })),
    ).toEqual([
      {
        ruleId: "@typescript-eslint/no-restricted-imports",
        message: `'${pkg}' import is restricted from being used. ${builtInReaderMessage}`,
      },
    ]);
  }
  const [allowed] = await eslint.lintText(
    "export const read = (text) => Bun.YAML.parse(text);\n",
    { filePath: join(root, "plant-bun-readers.mjs") },
  );
  expect(allowed?.messages ?? []).toEqual([]);
});
