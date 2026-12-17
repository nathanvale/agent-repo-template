import { afterAll, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import agentGatesPackage from "agent-gates/package.json" with { type: "json" };
import { glossaryFilesOf, mapFile } from "../../../scripts/glossary-map.ts";
import { checkRoutesBlock } from "../../../src/bootstrap/agents-routes.ts";
import {
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { EXPECTED_RULE_FILES } from "../../support/lint-rule-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";

const root = resolve(import.meta.dir, "../../..");
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
});

function scratch(prefix: string): string {
  const dir = testFolder(prefix);
  folders.push(dir);
  return dir;
}

function writeFileIn(dir: string, rel: string, content: string | Uint8Array) {
  const target = join(dir, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function readBiomeVcs(path: string): {
  enabled: unknown;
  clientKind: unknown;
  defaultBranch: unknown;
} {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof parsed !== "object" || parsed === null || !("vcs" in parsed))
    throw new Error(`${path} is missing a vcs object.`);
  const vcs: unknown = parsed.vcs;
  if (typeof vcs !== "object" || vcs === null)
    throw new Error(`${path} vcs must be an object.`);
  return {
    enabled: "enabled" in vcs ? vcs.enabled : undefined,
    clientKind: "clientKind" in vcs ? vcs.clientKind : undefined,
    defaultBranch: "defaultBranch" in vcs ? vcs.defaultBranch : undefined,
  };
}

test("package.json and generated-repository/settings/package.json carry no ESLint --cache flag", () => {
  for (const manifest of [
    "package.json",
    "generated-repository/settings/package.json",
  ]) {
    const parsed = JSON.parse(readFileSync(join(root, manifest), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(parsed.scripts.lint).not.toContain("--cache");
    expect(parsed.scripts.lint).toContain("--concurrency auto");
    expect(parsed.scripts.lint).toContain(
      "--suppressions-location recorded-hits/eslint-suppressions.json",
    );
    expect(parsed.scripts.lint).toContain("-f ./config/agent-lint-format.mjs");
    expect(parsed.scripts["format:check"]).toContain("--reporter=concise");
    expect(parsed.scripts["format:check"]).toContain("--max-diagnostics=10");
    expect(parsed.scripts["format:changed"]).toContain("--changed");
    expect(parsed.scripts["lint:md"]).toBe(
      "rumdl check --fail-on warning -q .",
    );
    expect(parsed.scripts["lint:md:fix"]).toBe(
      "rumdl check --fix --unfixable MD040 .",
    );
  }
});

test("check-routes block carries the safe ESLint autofix line in both variants", () => {
  const line =
    "- Apply safe lint fixes: `bunx eslint . --fix --fix-type layout,suggestion` (never `problem` fixes); preview with `--fix-dry-run -f json`.";
  expect(checkRoutesBlock()).toContain(line);
  expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain(line);
});

test("a planted ESLint finding prints one line with a docs link", () => {
  const ran = Bun.spawnSync(
    [
      join(root, "node_modules/.bin/eslint"),
      "--config",
      join(root, "eslint.config.mjs"),
      "--max-warnings",
      "0",
      "-f",
      join(root, "config/agent-lint-format.mjs"),
      "--stdin",
      "--stdin-filename",
      "planted.mjs",
    ],
    {
      cwd: root,
      stdin: new TextEncoder().encode(
        "// planted comment\nexport const value = 1;\n",
      ),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(ran.exitCode, `${ran.stderr.toString()}${ran.stdout.toString()}`).toBe(
    1,
  );
  const lines = ran.stdout.toString().trim().split("\n");
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("repository/no-comments");
  expect(lines[0]).toContain(
    "(https://github.com/nathanvale/agent-repo-template/blob/main/config/rule-docs/no-comments.md)",
  );
});

test("a planted unformatted file gives one concise format:check line", async () => {
  const dir = scratch("agent-format-");
  writeFileIn(dir, ".gitignore", "node_modules/\n");
  writeFileIn(
    dir,
    "biome.json",
    readFileSync(join(root, "biome.json"), "utf8"),
  );
  writeFileIn(dir, "unformatted.ts", "export const x={a:1,b:2}\n");
  const ran = await spawnBounded(
    [
      join(root, "node_modules/.bin/biome"),
      "format",
      "--reporter=concise",
      "--colors=off",
      "--max-diagnostics=10",
      "unformatted.ts",
    ],
    { cwd: dir },
  );
  expect(ran.exit).toBe(1);
  expect(ran.stdout + ran.stderr).toContain("unformatted.ts");
  expect(ran.stdout + ran.stderr).toContain("format");
});

test("biome.json and generated-repository/settings/biome.json set vcs.defaultBranch to origin/main", () => {
  for (const rel of [
    "biome.json",
    "generated-repository/settings/biome.json",
  ]) {
    const vcs = readBiomeVcs(join(root, rel));
    expect(vcs.enabled).toBe(true);
    expect(vcs.clientKind).toBe("git");
    expect(vcs.defaultBranch).toBe("origin/main");
  }
});

function createStaleMainRepository(
  configRel: string,
  upstreamCases: ReadonlyArray<{ rel: string; raw: string }>,
  branchCases: ReadonlyArray<{ rel: string; raw: string }>,
): string {
  const base = scratch("biome-default-branch-");
  const originDir = join(base, "origin.git");
  const workDir = join(base, "work");
  mkdirSync(originDir, { recursive: true });
  git(originDir, "init", "--bare", "--quiet");
  initRepository(workDir);
  git(workDir, "remote", "add", "origin", originDir);

  writeFileIn(
    workDir,
    "biome.json",
    readFileSync(join(root, configRel), "utf8"),
  );
  writeFileIn(workDir, ".gitignore", "node_modules/\n");
  writeFileIn(workDir, "base.ts", "export const base = { a: 1 };\n");
  git(workDir, "add", "--", "biome.json", ".gitignore", "base.ts");
  git(workDir, "commit", "--no-verify", "--quiet", "-m", "base");
  git(workDir, "push", "--quiet", "-u", "origin", "main");

  git(workDir, "checkout", "--quiet", "-b", "upstream-advance");
  for (const item of upstreamCases) {
    writeFileIn(workDir, item.rel, item.raw);
    git(workDir, "add", "--", item.rel);
    git(
      workDir,
      "commit",
      "--no-verify",
      "--quiet",
      "-m",
      `upstream ${item.rel}`,
    );
  }
  git(workDir, "push", "--quiet", "origin", "upstream-advance:main");
  git(workDir, "fetch", "--quiet", "origin");

  git(workDir, "checkout", "--quiet", "-b", "feature", "origin/main");
  for (const item of branchCases) {
    writeFileIn(workDir, item.rel, item.raw);
    git(workDir, "add", "--", item.rel);
  }
  git(workDir, "commit", "--no-verify", "--quiet", "-m", "branch edits");
  return workDir;
}

test(
  "format:changed touches only branch files when local main is behind origin/main",
  async () => {
    const upstreamCases: ReadonlyArray<{ rel: string; raw: string }> = [
      { rel: "upstream-root.ts", raw: "export const rootVal={a:1,b:2}\n" },
      {
        rel: "nested/upstream-nested.ts",
        raw: "export const nestedVal={c:3,d:4}\n",
      },
      { rel: "upstream-data.json", raw: '{"k":1,"m":2}\n' },
      { rel: "upstream-list.yaml", raw: "items: [one,   two]\n" },
    ];
    const branchCases: ReadonlyArray<{
      rel: string;
      raw: string;
      formatted: string;
    }> = [
      {
        rel: "branch-committed.ts",
        raw: "export const committedVal={e:5,f:6}\n",
        formatted: "export const committedVal = { e: 5, f: 6 };\n",
      },
      {
        rel: "branch-committed.json",
        raw: '{"u":7,"v":8}\n',
        formatted: '{ "u": 7, "v": 8 }\n',
      },
    ];

    for (const configRel of [
      "biome.json",
      "generated-repository/settings/biome.json",
    ]) {
      const workDir = createStaleMainRepository(
        configRel,
        upstreamCases,
        branchCases,
      );
      const ran = await spawnBounded(
        [
          join(root, "node_modules/.bin/biome"),
          "format",
          "--changed",
          "--write",
          "--reporter=concise",
          "--colors=off",
        ],
        { cwd: workDir },
      );
      expect(ran.exit).toBe(0);
      for (const item of branchCases) {
        expect(readFileSync(join(workDir, item.rel), "utf8")).toBe(
          item.formatted,
        );
      }
      for (const item of upstreamCases) {
        expect(readFileSync(join(workDir, item.rel), "utf8")).toBe(item.raw);
      }
    }
  },
  processWatchdog(5),
);

test("Biome-formatted workflow YAML still parses with Bun.YAML.parse", () => {
  const workflows = [
    ".github/workflows/ci.yml",
    "generated-repository/hosted-check/ci.yml",
  ];
  for (const rel of workflows) {
    const raw = readFileSync(join(root, rel), "utf8");
    const ran = Bun.spawnSync(
      [
        join(root, "node_modules/.bin/biome"),
        "format",
        `--stdin-file-path=${rel}`,
      ],
      {
        cwd: root,
        stdin: new TextEncoder().encode(raw),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(
      ran.exitCode,
      `${ran.stderr.toString()}${ran.stdout.toString()}`,
    ).toBe(0);
    const parsed = Bun.YAML.parse(ran.stdout.toString());
    expect(typeof parsed).toBe("object");
    expect(parsed).not.toBeNull();
  }
});

test("rumdl reports one line per Markdown finding, fixes em/en dashes to hyphens, leaves bare code fences, and formats for GitHub Actions", async () => {
  expect(agentGatesPackage.name).toBe("agent-gates");
  const dir = scratch("agent-md-");
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  copyFileSync(join(root, ".rumdl.toml"), join(dir, ".rumdl.toml"));
  writeFileIn(
    dir,
    "doc.md",
    "# Heading\n\nAlpha \u2014 beta \u2013 gamma.\n\n```\nplain()\n```\n",
  );

  const checked = await spawnBounded(
    [
      join(root, "node_modules/.bin/rumdl"),
      "check",
      "--fail-on",
      "warning",
      "-q",
      "doc.md",
    ],
    { cwd: dir },
  );
  expect(checked.exit).toBe(1);
  const lines = checked.stdout.trim().split("\n");
  expect(lines.some((line) => line.includes("[MD088]"))).toBe(true);
  expect(lines.some((line) => line.includes("[MD040]"))).toBe(true);

  const github = await spawnBounded(
    [
      join(root, "node_modules/.bin/rumdl"),
      "check",
      "--fail-on",
      "warning",
      "-q",
      "doc.md",
    ],
    { cwd: dir, env: { ...process.env, RUMDL_OUTPUT_FORMAT: "github" } },
  );
  expect(github.exit).toBe(1);
  expect(github.stdout).toContain("::warning file=doc.md");

  const fixed = await spawnBounded(
    [
      join(root, "node_modules/.bin/rumdl"),
      "check",
      "--fix",
      "--unfixable",
      "MD040",
      "doc.md",
    ],
    { cwd: dir },
  );
  expect(fixed.exit).toBe(1);
  const after = readFileSync(join(dir, "doc.md"), "utf8");
  expect(after).toContain("Alpha - beta - gamma.");
  expect(after).toContain("\n```\nplain()\n```\n");
});

test(
  "pre-commit hook checks staged copies without rewriting partly staged files, skips binary files, and refuses missing tools",
  async () => {
    const dir = scratch("agent-hook-");
    initRepository(dir);
    const mappedGlossaries = glossaryFilesOf(
      readFileSync(join(root, mapFile), "utf8"),
    );
    for (const rel of [
      ".githooks/pre-commit",
      "biome.json",
      "eslint.config.mjs",
      "glue-recorded.json",
      "tsconfig.json",
      "tsconfig.base.json",
      "package.json",
      mapFile,
      ...mappedGlossaries,
      "glossary-ownership.json",
      "names-plain-words.json",
      "recorded-hits/file-size.json",
      "recorded-hits/eslint-suppressions.json",
      "public-surface.json",
      "recorded-hits/names-check.json",
      "recorded-hits/unused-terms.json",
      ...EXPECTED_RULE_FILES,
      "config/process-runner-only.mjs",
      "config/subject-command-declarations.mjs",
      "config/subject-interface-imports.mjs",
      "scripts/check-names.ts",
      "scripts/check-file-size.ts",
      "scripts/refusal-entry.ts",
      "generated-repository/scripts/refusal-entry.ts",
      "scripts/prose-gate.ts",
      "generated-repository/scripts/prose-gate.ts",
      "scripts/glossary.ts",
      "scripts/glossary-additions.ts",
      "scripts/glossary-map.ts",
      "scripts/glossary-ownership.ts",
      "scripts/name-moves.ts",
      "scripts/name-words.ts",
      "scripts/plain-words.ts",
      "scripts/git-environment.ts",
      "scripts/process-runner.ts",
      "scripts/public-declarations.ts",
      "scripts/public-surface.ts",
      "scripts/repository-glossary.ts",
      "scripts/check-standards-block.ts",
      "scripts/marked-block.ts",
      "scripts/repository.ts",
      "scripts/staged-texts.ts",
      "scripts/surface-match.ts",
      "scripts/package-lister.ts",
    ]) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, rel), target);
    }
    writeFileIn(
      dir,
      "public-surface.json",
      JSON.stringify({ exports: [], consumedExports: [], importers: [] }),
    );
    git(dir, "config", "core.hooksPath", ".githooks");
    writeFileIn(dir, ".gitignore", "node_modules/\n");
    writeFileIn(dir, "notes.txt", "base\n");
    git(
      dir,
      "add",
      "--",
      ".gitignore",
      "notes.txt",
      mapFile,
      ...mappedGlossaries,
      "glossary-ownership.json",
      "names-plain-words.json",
      "recorded-hits/file-size.json",
      "recorded-hits/eslint-suppressions.json",
      "public-surface.json",
      "recorded-hits/names-check.json",
      "recorded-hits/unused-terms.json",
    );
    git(dir, "commit", "--no-verify", "--quiet", "-m", "base");
    const hookRun = { cwd: dir, env: { ...inherited(), ...gitEnv } };

    const missingTool = await spawnBounded(
      ["git", "commit", "--allow-empty", "-m", "missing"],
      hookRun,
    );
    expect(missingTool.exit).toBe(1);
    expect(missingTool.stderr).toContain("run bun install --frozen-lockfile");

    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));

    writeFileIn(dir, "recipe.json", '{"a":1,"b":2}\n');
    writeFileIn(dir, "recipe.bin", new Uint8Array([0, 1, 2, 3, 255, 0]));
    git(dir, "add", "--", "recipe.json", "recipe.bin");
    const unstagedContent = '{\n  "a": 1,\n  "b": 2\n}\n';
    writeFileIn(dir, "recipe.json", unstagedContent);

    const refusedPartial = await spawnBounded(
      ["git", "commit", "-m", "partial"],
      hookRun,
    );
    expect(refusedPartial.exit).toBe(1);
    expect(refusedPartial.stderr).toContain(
      "Some staged files also have unstaged edits, so the hook will not rewrite them",
    );
    expect(readFileSync(join(dir, "recipe.json"), "utf8")).toBe(
      unstagedContent,
    );

    writeFileIn(dir, "recipe.json", '{\n  "a": 1,\n  "b": 2\n}\n');
    git(dir, "add", "--", "recipe.json");
    writeFileIn(dir, "recipe.json", '{\n  "a": 1,\n  "b": 3\n}\n');
    writeFileIn(
      dir,
      "recipe.mjs",
      "// staged comment\nexport const value = 1;\n",
    );
    git(dir, "add", "--", "recipe.mjs");
    writeFileIn(dir, "recipe.mjs", "export const value = 1;\n");

    const refusedLint = await spawnBounded(
      ["git", "commit", "-m", "partial-lint"],
      hookRun,
    );
    expect(refusedLint.exit).toBe(1);
    expect(refusedLint.stdout + refusedLint.stderr).toContain(
      "repository/no-comments",
    );
    expect(readFileSync(join(dir, "recipe.mjs"), "utf8")).toBe(
      "export const value = 1;\n",
    );
  },
  processWatchdog(5),
);
