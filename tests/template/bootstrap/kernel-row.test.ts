import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  RECORDED_HITS_FILES,
  copiesOf,
  KERNEL_RECIPE,
  TEMPLATE_JSON_FILE,
} from "../../../src/shared/recipe.ts";
import * as copied from "../../support/recipe-copies.ts";
import { listFiles, ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { gitResult, initRepository } from "../../support/git-fixture.ts";
import {
  firstLayout,
  renamedLayout,
} from "../../support/kernel-repository-fixture.ts";
import {
  bootstrapRow,
  generatedJson,
  kernelRowFixture,
} from "../../support/recipe-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const run = kernelRowFixture();
const ownFiles = [
  ".agents/skills/agent-cli-kernel/SKILL.md",
  ".agents/skills/verify-cli/SKILL.md",
  ".changeset/README.md",
  ".changeset/config.json",
  ".claude/skills/agent-cli-kernel",
  ".claude/skills/verify-cli",
  ".fallowrc.json",
  ".githooks/post-checkout",
  ".githooks/post-merge",
  ".githooks/pre-commit",
  "GLOSSARY.md",
  "GLOSSARY-MAP.md",
  "CODING_STANDARDS.md",
  "names-plain-words.json",
  "recorded-hits/file-size.json",
  "public-surface.json",
  "recorded-hits/names-check.json",
  "recorded-hits/unused-terms.json",
  ...copied.REPOSITORY_CHECK_FILES.map((file) => `scripts/${file}`),
  ".github/ISSUE_TEMPLATE/issue.md",
  ".github/copilot-instructions.md",
  ".github/instructions/src.instructions.md",
  ".github/pull_request_template.md",
  ".github/workflows/ci.yml",
  ".github/workflows/copilot-setup-steps.yml",
  ".github/workflows/mutation.yml",
  ".gitignore",
  ".rumdl.toml",
  ".template.json",
  "AGENTS.md",
  "README.md",
  "biome.json",
  "bunfig.toml",
  ...copied.LINT_RULE_FILES.map((file) => `config/${file}`),
  "eslint.config.mjs",
  "recorded-hits/eslint-suppressions.json",
  "recorded-hits/fallow-approvals.json",
  ...RECORDED_HITS_FILES,
  "mise.lock",
  "mise.toml",
  "package.json",
  "repository-settings.json",
  "recorded-hits/fallow-test-only-exports.json",
  ...`branch-changes build-bundles check-commit-labels check-fallow-gate check-test-only-exports
    check-gated-paths check-recorded-health-sizes check-test-counts
    check-template-owned-paths fallow-audit-report fallow-entry-moves
    fallow-process fallow-health-at-base-settings recorded-health-growth
    recorded-hit-keys recorded-hits-git recorded-hits-json repo-settings`
    .split(/\s+/)
    .map((name) => `scripts/${name}.ts`),
  "scripts/rewrites/expect-messages.ts",
  "scripts/commit-labels/labels.ts",
  ...copied.REPOSITORY_SETTINGS_FILES.map(
    (f) => `scripts/repository-settings/${f}`,
  ),
  "scripts/test-run.ts",
  "src/cli.ts",
  "src/commands.ts",
  "tests/add-on-start-up.test.ts",
  "tests/changeset-action.test.ts",
  "tests/cli.test.ts",
  "tests/entry-files.test.ts",
  "tests/git-fixture.test.ts",
  "tests/pointer-skills.test.ts",
  "tests/support/bounded-wait.ts",
  "tests/support/git-fixture.ts",
  "tests/support/loopback-connect-probe.ts",
  "tests/support/quiet-test-output.ts",
  "tests/support/test-folder.ts",
  ...["folder", "report"].map((part) => `tests/support/test-run-${part}.ts`),
  "tsconfig.base.json",
  "tsconfig.json",
  "turbo.json",
].sort();

const importsOf = (source: string) =>
  [...source.matchAll(/\bfrom\s+"([^"]+)"/g)].map(([, from = ""]) => from);

describe("the kernel row", () => {
  test("copies folders that exist, and writes its own Template provenance values, which name no kernel commit", async () => {
    for (const { from, only } of copiesOf(KERNEL_RECIPE)) {
      expect([from, statSync(join(ROOT, from)).isDirectory()]).toEqual([
        from,
        true,
      ]);
      for (const name of only ?? [])
        expect([name, existsSync(join(ROOT, from, name))]).toEqual([
          name,
          true,
        ]);
    }
    const { destination, request } = run();
    await bootstrapRow(request);
    expect(existsSync(join(destination, TEMPLATE_JSON_FILE))).toBe(true);
    const retiredProvenance = join(destination, ".cli-design-template.json");
    expect(existsSync(retiredProvenance)).toBe(false);
    const provenance = generatedJson(destination, TEMPLATE_JSON_FILE);
    expect(provenance).toMatchObject({
      name: "demo-app",
      sourcePacket: "/abs/packets/demo",
    });
    expect(Object.keys(provenance as object).toSorted()).toEqual([
      "checkRoutesBlockSha256",
      "codingStandardsBlockSha256",
      "name",
      "namingRoutesBlockSha256",
      "sourcePacket",
      "templateDirty",
      "templateRevision",
    ]);
    expect(readFileSync(join(destination, "AGENTS.md"), "utf8")).not.toContain(
      "Template source:",
    );
    expect(JSON.stringify(provenance)).not.toContain(request.kernel.commit);
  });

  test.each([
    { name: "the first layout", layout: firstLayout },
    { name: "other folder names", layout: renamedLayout },
  ])(
    "gives a generated repository its settings and application files and no kernel source, from a kernel in $name, with every token substituted",
    async ({ layout }) => {
      const { destination, request } = run(layout);
      await bootstrapRow(request);
      expect(await listFiles(destination)).toEqual(ownFiles);
      const withToken = ownFiles
        .filter((file) => !file.startsWith(".claude/"))
        .filter((file) =>
          /__REPOSITORY_NAME__|__PACKAGE_NAME__|__SOURCE_PACKET__|__KERNEL_PIN__|__KERNEL_COMMIT__/.test(
            readFileSync(join(destination, file), "utf8"),
          ),
        );
      expect(withToken).toEqual([]);
      expect(readFileSync(join(destination, "src/cli.ts"), "utf8")).toContain(
        'cli: "demo-app",',
      );
      const changesetReadme = readFileSync(
        join(destination, ".changeset/README.md"),
        "utf8",
      );
      expect(changesetReadme).toContain(
        'bun run --bun changeset add --minor demo-app -m "<past-tense summary>"',
      );
      expect(changesetReadme).toContain("--package demo-app");
    },
  );

  test("names the kernel by its Pin: one dependency line, at the commit asked for in full", async () => {
    const { destination, request } = run();
    await bootstrapRow(request);
    const { dependencies } = generatedJson(destination, "package.json") as {
      dependencies: Record<string, string>;
    };
    expect(dependencies).toEqual({
      "agent-cli-kernel": `github:nathanvale/agent-cli-kernel#${request.kernel.commit}`,
    });
  });

  test("imports the kernel by its package name in the application files and the lint settings", async () => {
    const { destination, request } = run();
    await bootstrapRow(request);
    const imports = Object.fromEntries(
      ["src/cli.ts", "src/commands.ts", "eslint.config.mjs"].map((file) => [
        file,
        importsOf(readFileSync(join(destination, file), "utf8")).filter(
          (from) => from.includes("kernel"),
        ),
      ]),
    );
    expect(imports).toEqual({
      "src/cli.ts": ["agent-cli-kernel"],
      "src/commands.ts": ["agent-cli-kernel", "agent-cli-kernel"],
      "eslint.config.mjs": [
        "agent-cli-kernel/lint",
        "agent-cli-kernel/lint-rules",
      ],
    });
  });

  test("turns on no add-on's lint allowances, so a folder under src/addons/ gets the same lint rules as the rest of the application", async () => {
    const { destination, request } = run();
    await bootstrapRow(request);
    const settings = readFileSync(
      join(destination, "eslint.config.mjs"),
      "utf8",
    );
    expect(settings.match(/addons: [^,\n]*,/g)).toEqual(["addons: [],"]);
  });

  test("gives a check command with no stamp check step, combined Fallow quality check with recorded hits, and a recording script", async () => {
    const { destination, request } = run();
    await bootstrapRow(request);
    const { scripts } = generatedJson(destination, "package.json") as {
      scripts: Record<string, string>;
    };
    const { audit, health, rules } = generatedJson(
      destination,
      ".fallowrc.json",
    ) as {
      audit: {
        deadCodeBaseline?: string;
        dupesBaseline?: string;
        healthBaseline?: string;
      };
      health: { maxFileLines?: number };
      rules: Record<string, string>;
    };
    const recordedHits = {
      deadCode: generatedJson(
        destination,
        "recorded-hits/fallow-dead-code.json",
      ),
      duplicates: generatedJson(
        destination,
        "recorded-hits/fallow-duplicates.json",
      ),
      health: generatedJson(destination, "recorded-hits/fallow-health.json"),
    };
    expect({
      check: scripts.check,
      qualityFallow: scripts["quality:fallow"],
      recordHits: scripts["quality:fallow:record-hits"],
      stampScripts: Object.keys(scripts).filter((name) =>
        name.includes("stamp"),
      ),
      fallowSettings: {
        deadCodeBaseline: audit.deadCodeBaseline,
        dupesBaseline: audit.dupesBaseline,
        healthBaseline: audit.healthBaseline,
        typeOnlyDependencies: rules["type-only-dependencies"],
        cyclomatic: rules["complexity-cyclomatic"],
        cognitive: rules["complexity-cognitive"],
        crap: rules["complexity-crap"],
        fileLines: rules["complexity-file-lines"],
        maxFileLines: health.maxFileLines,
      },
      recordedHits,
    }).toEqual({
      check:
        "bun run check:static && turbo run build test --output-logs=errors-only",
      qualityFallow:
        "node_modules/.bin/fallow --format json --quiet --type-aware --type-aware-require complete --fail-on-issues --baseline-mode identity --baseline recorded-hits/fallow-dead-code.json --dupes-baseline recorded-hits/fallow-duplicates.json --health-baseline recorded-hits/fallow-health.json",
      recordHits:
        "node_modules/.bin/fallow --format json --quiet --type-aware --type-aware-require complete --save-baseline recorded-hits/fallow-dead-code.json && node_modules/.bin/fallow dupes --format json --quiet --save-baseline recorded-hits/fallow-duplicates.json && node_modules/.bin/fallow health --report-only --complexity --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-health.json && bun --no-install scripts/check-test-only-exports.ts --record && biome format --write recorded-hits",
      stampScripts: [],
      fallowSettings: {
        deadCodeBaseline: "recorded-hits/fallow-dead-code.json",
        dupesBaseline: "recorded-hits/fallow-duplicates.json",
        healthBaseline: "recorded-hits/fallow-health.json",
        typeOnlyDependencies: "off",
        cyclomatic: "error",
        cognitive: "error",
        crap: "off",
        fileLines: "error",
        maxFileLines: 500,
      },
      recordedHits: {
        deadCode: {
          kind: "dead-code",
          analysis_identity: {
            mode: "type-aware",
            semantic_schema_version: 3,
            capabilities: ["symbol-use", "type-coupling"],
            project_config_hash: "deferred:no-semantic-queries",
            backend_family: "typescript-go",
            completeness: "complete",
            node_modules: "present",
          },
          identity: "dc1",
          unused_files: [],
          unused_exports: [],
          unused_types: [],
          unused_dependencies: [],
          unused_dev_dependencies: [],
        },
        duplicates: {
          kind: "dupes",
          clone_groups: [],
          clone_fingerprints: [],
          normalized_clone_fingerprints: [],
        },
        health: {
          kind: "health",
          finding_counts: {},
          identity_finding_counts: {},
          runtime_coverage_findings: [],
          target_keys: [],
        },
      },
    });
  });

  test("leaves the nine zero-finding default Fallow rules at Fallow's default severity", async () => {
    const { destination, request } = run();
    await bootstrapRow(request);
    const { rules } = generatedJson(destination, ".fallowrc.json") as {
      rules: Record<string, string>;
    };
    const defaultEnabledRules = [
      "unused-class-members",
      "unused-enum-members",
      "duplicate-exports",
      "misconfigured-dependency-overrides",
      "unused-dev-dependencies",
      "unused-optional-dependencies",
      "duplicate-export-aliases",
      "unlisted-binaries",
      "unused-dependency-overrides",
    ];
    expect(
      defaultEnabledRules.filter((rule) => Object.hasOwn(rules, rule)),
    ).toEqual([]);
  });

  test("ignores .worktrees in the generated repository without a personal Git ignore file", async () => {
    const { destination, request } = run();
    await bootstrapRow(request);
    initRepository(destination);
    const worktree = gitResult(
      destination,
      "-c",
      "core.excludesFile=/dev/null",
      "check-ignore",
      ".worktrees/example/src/cli.ts",
    );
    const source = gitResult(
      destination,
      "-c",
      "core.excludesFile=/dev/null",
      "check-ignore",
      "src/cli.ts",
    );
    expect({
      worktree: {
        exitCode: worktree.exitCode,
        stdout: worktree.stdout.toString(),
        stderr: worktree.stderr.toString(),
      },
      source: {
        exitCode: source.exitCode,
        stdout: source.stdout.toString(),
        stderr: source.stderr.toString(),
      },
    }).toEqual({
      worktree: {
        exitCode: 0,
        stdout: ".worktrees/example/src/cli.ts\n",
        stderr: "",
      },
      source: {
        exitCode: 1,
        stdout: "",
        stderr: "",
      },
    });
  });

  test(
    "leaves Markdown with front matter and plain Markdown byte-identical when formatting a generated repository, while still checking TypeScript",
    async () => {
      const { destination, request } = run();
      await bootstrapRow(request);
      initRepository(destination);
      const biome = join(ROOT, "node_modules/.bin/biome");
      const frontmatterNote = [
        "---",
        "name: example-note",
        "title: 'Single quoted'",
        "placeholder: {{title}}",
        "tags:",
        "  - template",
        "  - markdown",
        "---",
        "",
        "# Example Note",
        "",
        "* Keep approved template formatting",
        "",
        "| Key | Value |",
        "| --- | --- |",
        "| a | 1 |",
        "",
      ].join("\n");
      const plainNote = [
        "# Plain Markdown",
        "",
        "* bullet one",
        "* bullet two",
        "",
        "Paragraph with   preserved spacing.",
        "",
      ].join("\n");
      mkdirSync(join(destination, "notes"), { recursive: true });
      writeFileSync(join(destination, "notes/frontmatter.md"), frontmatterNote);
      writeFileSync(join(destination, "notes/plain.md"), plainNote);
      const markdownPaths = [
        ".agents/skills/agent-cli-kernel/SKILL.md",
        ".agents/skills/verify-cli/SKILL.md",
        "notes/frontmatter.md",
        "notes/plain.md",
      ];
      const readMarkdown = () =>
        Object.fromEntries(
          markdownPaths.map((file) => [
            file,
            readFileSync(join(destination, file), "utf8"),
          ]),
        );
      const before = readMarkdown();
      expect(before[".agents/skills/agent-cli-kernel/SKILL.md"]).toMatch(
        /^---\nname: agent-cli-kernel\n/,
      );
      expect(before[".agents/skills/verify-cli/SKILL.md"]).toMatch(
        /^---\nname: verify-cli\n/,
      );

      const check = await spawnBounded([biome, "format", "."], {
        cwd: destination,
        processGroup: true,
      });
      const write = await spawnBounded([biome, "format", "--write", "."], {
        cwd: destination,
        processGroup: true,
      });
      const after = readMarkdown();
      expect({ checkExit: check.exit, writeExit: write.exit, after }).toEqual({
        checkExit: 0,
        writeExit: 0,
        after: before,
      });

      writeFileSync(
        join(destination, "src/unformatted.ts"),
        "export const answer=42\n",
      );
      const control = await spawnBounded([biome, "format", "."], {
        cwd: destination,
        processGroup: true,
      });
      expect({
        exit: control.exit,
        namesFile: control.stderr.includes("src/unformatted.ts"),
        reportsFormat: control.stderr.includes("Formatter would have printed"),
      }).toEqual({
        exit: 1,
        namesFile: true,
        reportsFormat: true,
      });
    },
    processWatchdog(3),
  );
});

describe("the template's own test command", () => {
  test(
    "runs no test file from the files a generated repository gets, which cannot run before Bootstrap places them",
    async () => {
      const run = await spawnBounded(
        [process.execPath, "test", "./generated-repository"],
        { cwd: ROOT, processGroup: true },
      );
      expect({
        exit: run.exit,
        noFile: run.stderr.includes("did not match any test files"),
      }).toEqual({ exit: 1, noFile: true });
    },
    processWatchdog(1),
  );
});
