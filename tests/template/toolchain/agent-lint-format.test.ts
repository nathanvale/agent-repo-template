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
import { checkRoutesBlock } from "../../../src/agents-routes.ts";
import { git, gitEnv, initRepository } from "../../support/git-fixture.ts";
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
  expect(checkRoutesBlock("template")).toContain(line);
  expect(checkRoutesBlock("generated")).toContain(line);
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
  expect(ran.exitCode).toBe(1);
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
    expect(ran.exitCode).toBe(0);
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
    for (const rel of [
      ".githooks/pre-commit",
      "biome.json",
      "eslint.config.mjs",
      "glue-recorded.json",
      "tsconfig.json",
      "tsconfig.base.json",
      "package.json",
      "GLOSSARY.md",
      "GLOSSARY-MAP.md",
      "docs/agents/GLOSSARY.md",
      "src/repository-settings/GLOSSARY.md",
      "src/commits/GLOSSARY.md",
      "glossary-ownership.json",
      "names-plain-words.json",
      "recorded-hits/file-size.json",
      "recorded-hits/eslint-suppressions.json",
      "tests/template/names-check/public-surface.json",
      "tests/template/names-check/recorded-hits.json",
      "tests/template/names-check/recorded-unused-terms.json",
      "config/agent-lint-format.mjs",
      "config/anti-slop-bindings.mjs",
      "config/anti-slop-rules.mjs",
      "config/anti-slop-type-rules.mjs",
      "config/payload-rules.mjs",
      "config/platform-rules.mjs",
      "config/rule-docs.mjs",
      "config/template-rules.mjs",
      "scripts/check-names.ts",
      "scripts/check-file-size.ts",
      "scripts/glossary.ts",
      "scripts/glossary-additions.ts",
      "scripts/glossary-map.ts",
      "scripts/glossary-ownership.ts",
      "scripts/name-moves.ts",
      "scripts/name-words.ts",
      "scripts/plain-words.ts",
      "scripts/process-runner.ts",
      "scripts/public-declarations.ts",
      "scripts/public-surface.ts",
      "scripts/repository-glossary.ts",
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
      "tests/template/names-check/public-surface.json",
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
      "GLOSSARY.md",
      "GLOSSARY-MAP.md",
      "docs/agents/GLOSSARY.md",
      "src/repository-settings/GLOSSARY.md",
      "src/commits/GLOSSARY.md",
      "glossary-ownership.json",
      "names-plain-words.json",
      "recorded-hits/file-size.json",
      "recorded-hits/eslint-suppressions.json",
      "tests/template/names-check/public-surface.json",
      "tests/template/names-check/recorded-hits.json",
      "tests/template/names-check/recorded-unused-terms.json",
    );
    git(dir, "commit", "--no-verify", "--quiet", "-m", "base");

    const missingTool = await spawnBounded(
      ["git", "commit", "--allow-empty", "-m", "missing"],
      {
        cwd: dir,
        env: { ...process.env, ...gitEnv },
      },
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
      {
        cwd: dir,
        env: { ...process.env, ...gitEnv },
      },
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
      {
        cwd: dir,
        env: { ...process.env, ...gitEnv },
      },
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
