import { readFileSync } from "node:fs";
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import antiSlop from "./config/anti-slop-rules.mjs";
import entryRules, { signalEntries } from "./config/entry-rules.mjs";
import gitEnvironmentRules from "./config/git-environment-rules.mjs";
import kernelTestRules from "./config/kernel-test-rules.mjs";
import payloadRules from "./config/payload-rules.mjs";
import platformRules from "./config/platform-rules.mjs";
import processRunnerOnlyRules from "./config/process-runner-only.mjs";
import { ruleDocsUrl } from "./config/rule-docs.mjs";
import subjectInterfaceRules from "./config/subject-interface-imports.mjs";
import templateRules from "./config/template-rules.mjs";
import testApiRules from "./config/test-api-rules.mjs";
import testRules from "./config/test-rules.mjs";
import { origin } from "./config/value-origin.mjs";
import tseslint from "typescript-eslint";

const glueDocs = ruleDocsUrl("scripts-are-glue");
const shippedSubjectFiles = [
  "src/commits/labels.ts",
  "src/repository-settings/fixture-file-seam.ts",
  "src/repository-settings/github-fixture-seam.ts",
  "src/repository-settings/github-seam.ts",
  "src/repository-settings/label-fixture-seam.ts",
  "src/repository-settings/labels.ts",
  "src/repository-settings/ruleset-read.ts",
  "src/repository-settings/ruleset-record.ts",
  "src/repository-settings/settings-apply.ts",
  "src/repository-settings/settings-definition.ts",
  "src/repository-settings/settings-drift.ts",
  "src/repository-settings/settings-read.ts",
  "src/repository-settings/settings-refusal.ts",
  "src/repository-settings/workflow-checks.ts",
];
const bunBuiltInReaders = [
  "yaml",
  "js-yaml",
  "smol-toml",
  "@iarna/toml",
  "toml",
  "jsonc-parser",
  "json5",
  "strip-json-comments",
];
const bunBuiltInReaderMessage =
  "Use Bun's built-in reader: Bun.YAML, Bun.TOML or Bun.JSONC. Repair: remove this third-party parser import and use Bun.YAML, Bun.TOML or Bun.JSONC.";
const glueRepair =
  "Repair: move the logic into a front-door command (src/cli.ts), whose refusal carries its own repair, and call that command from here.";
const glueMaxLines = 20;
const glueLogicNodes = [
  "IfStatement",
  "ConditionalExpression",
  "LogicalExpression",
  "SwitchStatement",
  "TryStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ClassDeclaration",
  "ClassExpression",
];
const gitEnvironmentHelpers = ["inherited", "withoutGitLocation"];
const detachedSpawnOwners = [
  {
    path: "tests/template/fallow/fallow-gate-limit.test.ts",
    reason:
      "Each case stops the gate's group and the Fallow group it recorded with its own watchdog, because the hang under test is a group that ignores its own stop.",
  },
];
const rootedFileReadOwners = [
  {
    path: "scripts/test-run.ts",
    reason:
      "Opens the test run process mark with O_NOFOLLOW | O_NONBLOCK and verifies the open descriptor with fstatSync, and writes the temp mark with O_CREAT | O_EXCL | O_NOFOLLOW.",
  },
  {
    path: "scripts/root-file.ts",
    reason:
      "Generated-repository rooted file helper that opens with O_NOFOLLOW and verifies the open descriptor with fstatSync.",
  },
  {
    path: "src/template-upgrade/worktree.ts",
    reason:
      "Opens worktree files with O_NOFOLLOW | O_NONBLOCK and verifies handle.stat().isFile() on the open descriptor, and writes temp files with O_CREAT | O_EXCL | O_NOFOLLOW.",
  },
];
const toolchainLookupOwners = [
  {
    path: "src/doctor/doctor.ts",
    reason:
      "Reads node_modules/agent-cli-kernel/.bun-tag; bunfig.toml uses isolated linking with symbolic links and hard links under node_modules, which the rooted reader refuses.",
  },
];
const glueRecordedPaths = JSON.parse(
  readFileSync(new URL("./glue-recorded.json", import.meta.url), "utf8"),
).hits.map((hit) => hit.path);

const glueExitMembers = new Set(["exit", "exitCode"]);
const reportGlueExit = (context, node, target) => {
  const resolved = origin(context, target);
  if (resolved?.module === "process" && glueExitMembers.has(resolved.name))
    context.report({
      node,
      messageId: "exit",
      data: { member: resolved.name },
    });
};

const scriptsAreGlue = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description: `scripts/ holds only thin glue that calls front-door commands: no exit codes, no throw, no logic, at most ${String(glueMaxLines)} lines.`,
      url: glueDocs,
    },
    messages: {
      exit: `scripts/ is glue and never sets an exit code (process.{{member}}). ${glueRepair}`,
      throw: `scripts/ is glue and never throws. ${glueRepair}`,
      logic: `scripts/ is glue and holds no logic ({{kind}}). ${glueRepair}`,
      length: `scripts/ glue is at most ${String(glueMaxLines)} lines; this file has {{lines}}. ${glueRepair}`,
    },
  },
  create(context) {
    const logic = Object.fromEntries(
      glueLogicNodes.map((kind) => [
        kind,
        (node) => context.report({ node, messageId: "logic", data: { kind } }),
      ]),
    );
    return {
      ...logic,
      Program(node) {
        const all = context.sourceCode.lines;
        const lines = all.at(-1) === "" ? all.length - 1 : all.length;
        if (lines > glueMaxLines)
          context.report({
            node,
            messageId: "length",
            data: { lines: String(lines) },
          });
      },
      ThrowStatement(node) {
        context.report({ node, messageId: "throw" });
      },
      MemberExpression(node) {
        reportGlueExit(context, node, node);
      },
      CallExpression(node) {
        if (node.callee.type === "Identifier")
          reportGlueExit(context, node, node.callee);
      },
    };
  },
};

const localRules = {
  rules: {
    ...kernelTestRules.rules,
    ...templateRules.rules,
    ...testApiRules.rules,
    ...testRules.rules,
    ...platformRules.rules,
    ...payloadRules.rules,
    ...processRunnerOnlyRules.rules,
    ...gitEnvironmentRules.rules,
    ...subjectInterfaceRules.rules,
    ...entryRules.rules,
    "scripts-are-glue": scriptsAreGlue,
  },
};

const moduleMockingExemptions = [
  {
    path: "tests/support/quiet-test-output.ts",
    reason:
      "The template's test API wrapper replaces bun:test once, in the test preload, so every test file sees the wrapped test and afterEach; no test file mocks a module.",
  },
];

export default defineConfig(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "coverage/**",
      ".fallow/**",
      ".worktrees/**",
      ".review/**",
      "generated-repository/**",
    ],
  },
  { linterOptions: { noInlineConfig: true } },
  {
    files: ["**/*.ts"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "@typescript-eslint/consistent-type-assertions": [
        "error",
        { assertionStyle: "never" },
      ],
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: false },
      ],
      "no-console": "error",
    },
  },
  {
    files: ["**/*.{ts,mts,cts,mjs}"],
    plugins: { repository: localRules },
    rules: {
      "preserve-caught-error": [
        "error",
        {
          requireCatchParameter: true,
          errorClassNames: [{ name: "CliError", argumentPosition: 6 }],
        },
      ],
      "repository/no-comments": "error",
      "repository/no-host-path-literal": "error",
    },
  },
  {
    files: ["**/*.ts.txt"],
    languageOptions: { parser: tseslint.parser },
    plugins: { repository: localRules },
    rules: { "repository/no-comments": "error" },
  },
  {
    files: ["src/cli.ts", "src/pin/**/*.ts", "src/doctor/doctor.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.name='process'][property.name='stdout']",
          message:
            "Route handlers must not write to process.stdout directly. Repair: return message and data through context.result so the kernel renders the single result.",
        },
      ],
    },
  },

  {
    files: ["src/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}"],
    plugins: { repository: localRules },
    rules: {
      "repository/no-loose-source-with-subjects": [
        "error",
        { exemptFiles: ["cli.ts", "commands.ts", "front-door-commands.ts"] },
      ],
    },
  },
  {
    files: [
      "src/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "scripts/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "tests/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
    ],
    plugins: { repository: localRules },
    rules: {
      "repository/subject-interface-imports": [
        "error",
        {
          shippedFiles: shippedSubjectFiles,
          sharedFolders: ["shared"],
          restrictSubjectCommandImports: true,
          restrictCommandDeclarations: true,
          restrictCommandRegistryImports: true,
          commandRegistryFiles: ["src/front-door-commands.ts"],
        },
      ],
    },
  },
  {
    files: [
      "src/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "scripts/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
    ],
    ignores: ["scripts/process-runner.ts"],
    plugins: { repository: localRules },
    rules: {
      "repository/process-runner-only": ["error", { directExit: "fallow" }],
    },
  },
  {
    files: ["tests/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}"],
    plugins: { repository: localRules },
    rules: {
      "repository/process-runner-only": ["error", { spawns: "detached" }],
    },
  },
  {
    files: [
      "src/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "scripts/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "tests/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
    ],
    plugins: { repository: localRules },
    rules: {
      "repository/git-spawn-environment": [
        "error",
        { helpers: gitEnvironmentHelpers },
      ],
    },
  },
  {
    files: [
      "src/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "scripts/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
    ],
    plugins: { repository: localRules },
    rules: { "repository/git-spawn-safety": "error" },
  },
  {
    files: detachedSpawnOwners.map(({ path }) => path),
    plugins: { repository: localRules },
    rules: {
      "repository/process-runner-only": ["error", { spawns: "none" }],
    },
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    ignores: signalEntries.map(({ path }) => path),
    plugins: { repository: localRules },
    rules: { "repository/entry-names-repair": "error" },
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    plugins: { repository: localRules },
    rules: {
      "repository/no-locale-compare": "error",
      "repository/no-in-operator": "error",
      "repository/no-swallowed-catch": "error",
      "repository/repair-through-refusal-line": "error",
      "repository/no-lossy-text-encoding": "error",
      "repository/decoder-owner": "error",
      "repository/no-whole-body-text": "error",
      "repository/no-lossy-buffer-text": "error",
      "repository/git-path-list-owner": "error",
    },
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    ignores: [...rootedFileReadOwners, ...toolchainLookupOwners].map(
      ({ path }) => path,
    ),
    plugins: { repository: localRules },
    rules: { "repository/rooted-file-reads": "error" },
  },
  {
    files: ["scripts/**/*.{ts,mts,cts,js,mjs,cjs}"],
    ignores: glueRecordedPaths,
    plugins: { repository: localRules },
    rules: { "repository/scripts-are-glue": "error" },
  },
  {
    files: ["tests/**/*.{ts,mts,cts}"],
    plugins: { repository: localRules },
    rules: {
      "repository/require-to-throw-message": "error",
      "repository/require-exit-code-message": "error",
      "repository/no-collapsed-boolean-expect": "error",
      "repository/require-awaited-async-expect": "error",
      "repository/tests-use-test-folder": "error",
      "repository/tests-no-sleep": "error",
      "repository/tests-no-only": "error",
      "repository/tests-use-bounded-wait": "error",
      "repository/tests-skip-reason": "error",
      "repository/tests-stub-tools": "error",
    },
  },
  {
    files: ["**/*.{mts,cts,tsx,jsx}"],
    languageOptions: { parser: tseslint.parser },
  },
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    ignores: [
      ".agent/**",
      ".agents/**",
      ".claude/**",
      ".codex/**",
      ".continue/**",
      ".cursor/**",
      ".gemini/**",
      ".opencode/**",
      ".pi/**",
      ".roo/**",
      ".windsurf/**",
    ],
    plugins: { "anti-slop": antiSlop },
    rules: {
      "anti-slop/no-chained-type-assertions": "error",
      "anti-slop/no-accumulating-spread": "error",
      "anti-slop/no-widen-then-assert": "error",
      "anti-slop/no-unknown-type-aliases": "error",
      "anti-slop/no-module-mocking": "error",
      "anti-slop/no-reduce-accumulator-copy": "error",
    },
  },
  {
    files: moduleMockingExemptions.map(({ path }) => path),
    rules: { "anti-slop/no-module-mocking": "off" },
  },
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: bunBuiltInReaders.map((name) => ({
            name,
            message: bunBuiltInReaderMessage,
          })),
          patterns: [
            {
              group: bunBuiltInReaders.map((name) => `${name}/*`),
              message: bunBuiltInReaderMessage,
            },
          ],
        },
      ],
    },
  },
  {
    files: ["**/*.{ts,mts,cts}"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { args: "all", argsIgnorePattern: "^_" },
      ],
    },
  },
);
