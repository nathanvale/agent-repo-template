import { afterEach, expect, test } from "bun:test";
import { copyFile, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkMoveUnchanged,
  checkoutSeams,
  findPathsNaming,
  parseMoveDiffFindings,
} from "../../../src/source-layout/source-layout.ts";
import { gitEnv } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const ROOT = join(import.meta.dir, "../../..");
const created: string[] = [];

afterEach(async () => {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: { ...process.env, ...gitEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`,
    );
  }
  return result.stdout.toString().trim();
}

async function initRepo(): Promise<string> {
  const root = testFolder("source-layout-helpers-");
  created.push(root);
  git(root, ["init", "-b", "main"]);
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "tests"), { recursive: true });
  await writeFile(join(root, "src/old-thing.ts"), "export const value = 1;\n");
  await writeFile(
    join(root, "src/caller.ts"),
    'import { value } from "./old-thing.ts";\nexport const doubled = value * 2;\n',
  );
  await writeFile(
    join(root, "tests/old-thing.test.ts"),
    'import { expect, test } from "bun:test";\nimport { value } from "../src/old-thing.ts";\n\ntest("returns one", () => {\n  expect(value).toBe(1);\n});\n',
  );
  await writeFile(
    join(root, "README.md"),
    "See src/old-thing.ts for details.\n",
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/caller.ts",
    "tests/old-thing.test.ts",
    "README.md",
  ]);
  git(root, ["commit", "-m", "chore: initial fixture"]);
  return root;
}

function runFrontDoor(args: readonly string[]) {
  const result = Bun.spawnSync(["bun", "src/cli.ts", ...args], {
    cwd: ROOT,
    env: { ...process.env, ...gitEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

test("findPathsNaming lists every tracked file naming a path by full path or basename and skips untracked files", async () => {
  const root = await initRepo();
  await writeFile(
    join(root, "untracked.md"),
    "Untracked mention of src/old-thing.ts\n",
  );

  const outcome = findPathsNaming(root, "src/old-thing.ts");
  expect(outcome).toEqual({
    kind: "ok",
    needle: "src/old-thing.ts",
    paths: ["README.md", "src/caller.ts", "tests/old-thing.test.ts"],
  });

  const cli = runFrontDoor([
    "paths",
    "naming",
    "src/old-thing.ts",
    "--root",
    root,
    "--json",
  ]);
  expect(cli.exitCode).toBe(0);
  const parsed = JSON.parse(cli.stdout) as {
    readonly result: { readonly data: { readonly paths: readonly string[] } };
  };
  expect(parsed.result.data.paths).toEqual([
    "README.md",
    "src/caller.ts",
    "tests/old-thing.test.ts",
  ]);
});

test("findPathsNaming returns an empty list when no tracked file names the path and refuses git errors", async () => {
  const root = await initRepo();
  expect(findPathsNaming(root, "src/absent-file.ts")).toEqual({
    kind: "ok",
    needle: "src/absent-file.ts",
    paths: [],
  });

  const failed = findPathsNaming(root, "src/old-thing.ts", () => ({
    exitCode: 2,
    signalCode: null,
    stdout: "",
    stderr: "fatal: bad tree",
  }));
  expect(failed).toEqual({ kind: "git-failed", detail: "fatal: bad tree" });
});

test("checkMoveUnchanged passes when a move updates only import/from lines under tests/", async () => {
  const root = await initRepo();
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-b", "move-branch"]);

  await mkdir(join(root, "src/thing"), { recursive: true });
  await rm(join(root, "src/old-thing.ts"));
  await writeFile(
    join(root, "src/thing/thing.ts"),
    "export const value = 1;\n",
  );
  await writeFile(
    join(root, "tests/old-thing.test.ts"),
    'import { expect, test } from "bun:test";\nimport {\n  value,\n} from "../src/thing/thing.ts";\n\ntest("returns one", () => {\n  expect(value).toBe(1);\n});\n',
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/thing/thing.ts",
    "tests/old-thing.test.ts",
  ]);
  git(root, ["commit", "-m", "refactor: move old-thing into src/thing"]);

  const outcome = await checkMoveUnchanged(root, base);
  expect(outcome).toEqual({ kind: "unchanged", mergeBase: base });

  const cli = runFrontDoor(["move", "unchanged", base, "--root", root]);
  expect(cli.exitCode).toBe(0);
});

test("checkMoveUnchanged negative control: fails when a move changes one toBe value under tests/", async () => {
  const root = await initRepo();
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-b", "bad-move"]);

  await writeFile(
    join(root, "tests/old-thing.test.ts"),
    'import { expect, test } from "bun:test";\nimport { value } from "../src/thing/thing.ts";\n\ntest("returns one", () => {\n  expect(value).toBe(2);\n});\n',
  );
  git(root, ["add", "tests/old-thing.test.ts"]);
  git(root, ["commit", "-m", "refactor: move with mutated assertion"]);

  const outcome = await checkMoveUnchanged(root, base);
  expect(outcome.kind).toBe("changed");
  if (outcome.kind === "changed") {
    expect(outcome.findings).toEqual([
      { file: "tests/old-thing.test.ts", line: "-  expect(value).toBe(1);" },
      { file: "tests/old-thing.test.ts", line: "+  expect(value).toBe(2);" },
    ]);
  }

  const cli = runFrontDoor(["move", "unchanged", base, "--root", root]);
  expect(cli.exitCode).toBe(3);
  expect(`${cli.stdout}\n${cli.stderr}`).toContain("tests/old-thing.test.ts");
  expect(`${cli.stdout}\n${cli.stderr}`).toContain("toBe(2)");
  expect(`${cli.stdout}\n${cli.stderr}`).toContain("Repair:");
});

test("checkMoveUnchanged compares against merge-base when main advances and refuses unknown revisions", async () => {
  const root = await initRepo();
  git(root, ["checkout", "-b", "move-branch"]);
  await writeFile(
    join(root, "tests/old-thing.test.ts"),
    'import { expect, test } from "bun:test";\nimport { value } from "../src/thing/thing.ts";\n\ntest("returns one", () => {\n  expect(value).toBe(1);\n});\n',
  );
  git(root, ["add", "tests/old-thing.test.ts"]);
  git(root, ["commit", "-m", "refactor: update import"]);

  git(root, ["checkout", "main"]);
  await writeFile(
    join(root, "tests/unrelated.test.ts"),
    'import { expect, test } from "bun:test";\ntest("main work", () => { expect(true).toBe(true); });\n',
  );
  git(root, ["add", "tests/unrelated.test.ts"]);
  git(root, ["commit", "-m", "test: unrelated main test"]);
  git(root, ["checkout", "move-branch"]);

  const outcome = await checkMoveUnchanged(root, "main");
  expect(outcome.kind).toBe("unchanged");

  const missing = await checkMoveUnchanged(root, "nonexistent-revision-xyz");
  expect(missing.kind).toBe("git-failed");
});

test("property: parseMoveDiffFindings drops every import/from line and catches every non-import edit", () => {
  const cases = Array.from({ length: 10 }, (_, index) => ({
    file: `tests/area-${index}/case-${index}.test.ts`,
    importOld: `-import { fn${index} } from "../../src/old-${index}.ts";`,
    importNew: `+import { fn${index} } from "../../src/sub-${index}/sub-${index}.ts";`,
    fromNew: `+} from "../../src/sub-${index}/sub-${index}.ts";`,
    bodyChange: `+  expect(fn${index}()).toBe(${index + 1});`,
  }));

  const diff = cases
    .map((entry) =>
      [
        `diff --git a/${entry.file} b/${entry.file}`,
        `--- a/${entry.file}`,
        `+++ b/${entry.file}`,
        "@@ -1,4 +1,4 @@",
        entry.importOld,
        entry.importNew,
        entry.fromNew,
        entry.bodyChange,
      ].join("\n"),
    )
    .join("\n");

  expect(parseMoveDiffFindings(diff)).toEqual(
    cases.map((entry) => ({ file: entry.file, line: entry.bodyChange })),
  );
});

test("parseMoveDiffFindings reports removed --flag and added ++x inside a hunk while skipping file headers", () => {
  const diff = [
    "diff --git a/tests/flags.test.ts b/tests/flags.test.ts",
    "index 1111111..2222222 100644",
    "--- a/tests/flags.test.ts",
    "+++ b/tests/flags.test.ts",
    "@@ -4,2 +4,2 @@",
    "---flag",
    "+++x",
  ].join("\n");

  expect(parseMoveDiffFindings(diff)).toEqual([
    { file: "tests/flags.test.ts", line: "---flag" },
    { file: "tests/flags.test.ts", line: "+++x" },
  ]);
});

test("checkMoveUnchanged allows a pure src path rename in test lines", async () => {
  const root = await initRepo();
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    'import { expect, test } from "bun:test";\n\ntest("names file", () => {\n  const target = "src/old-thing.ts";\n  expect(target.length).toBeGreaterThan(0);\n});\n',
  );
  git(root, ["add", "tests/path-ref.test.ts"]);
  git(root, ["commit", "-m", "test: add path reference fixture"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-b", "rename-branch"]);

  await mkdir(join(root, "src/thing"), { recursive: true });
  await rm(join(root, "src/old-thing.ts"));
  await writeFile(
    join(root, "src/thing/thing.ts"),
    "export const value = 1;\n",
  );
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    'import { expect, test } from "bun:test";\n\ntest("names file", () => {\n  const target = "src/thing/thing.ts";\n  expect(target.length).toBeGreaterThan(0);\n});\n',
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/thing/thing.ts",
    "tests/path-ref.test.ts",
  ]);
  git(root, [
    "commit",
    "-m",
    "refactor: rename old-thing and update test path",
  ]);

  expect(await checkMoveUnchanged(root, base)).toEqual({
    kind: "unchanged",
    mergeBase: base,
  });
});

test("checkMoveUnchanged reports a src path rename plus one edited line in a test", async () => {
  const root = await initRepo();
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    'import { expect, test } from "bun:test";\n\ntest("names file", () => {\n  const target = "src/old-thing.ts";\n  const expected = 16;\n  expect(target.length).toBe(expected);\n});\n',
  );
  git(root, ["add", "tests/path-ref.test.ts"]);
  git(root, ["commit", "-m", "test: add path reference fixture"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-b", "rename-plus-edit"]);

  await mkdir(join(root, "src/thing"), { recursive: true });
  await rm(join(root, "src/old-thing.ts"));
  await writeFile(
    join(root, "src/thing/thing.ts"),
    "export const value = 1;\n",
  );
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    'import { expect, test } from "bun:test";\n\ntest("names file", () => {\n  const target = "src/thing/thing.ts";\n  const expected = 16;\n  expect(target.length).toBe(99);\n});\n',
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/thing/thing.ts",
    "tests/path-ref.test.ts",
  ]);
  git(root, ["commit", "-m", "refactor: rename old-thing and edit assertion"]);

  expect(await checkMoveUnchanged(root, base)).toEqual({
    kind: "changed",
    mergeBase: base,
    findings: [
      {
        file: "tests/path-ref.test.ts",
        line: "-  expect(target.length).toBe(expected);",
      },
      {
        file: "tests/path-ref.test.ts",
        line: "+  expect(target.length).toBe(99);",
      },
    ],
    fileRefusals: [],
  });
});

test("move:unchanged through the front door accepts a path rewritten to a declared fold and refuses it without the fold", async () => {
  const root = await initRepo();
  const pathRef = (path: string) =>
    `test("names file", () => {\n  run("${path}", x);\n});\n`;
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    pathRef("src/old-thing.ts"),
  );
  git(root, ["add", "tests/path-ref.test.ts"]);
  git(root, ["commit", "-m", "test: add path reference fixture"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  await mkdir(join(root, "src/thing"), { recursive: true });
  await rm(join(root, "src/old-thing.ts"));
  await writeFile(
    join(root, "src/thing/command.ts"),
    'export function command(): string {\n  return "a folded command with no line in common with its old file";\n}\n',
  );
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    pathRef("src/thing/command.ts"),
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/thing/command.ts",
    "tests/path-ref.test.ts",
  ]);
  git(root, [
    "commit",
    "-m",
    "refactor: fold old-thing into the thing command",
  ]);
  const move = ["move", "unchanged", base, "--root", root];

  const withoutFold = runFrontDoor(move);
  expect(withoutFold.exitCode).toBe(3);
  expect(`${withoutFold.stdout}\n${withoutFold.stderr}`).toContain(
    "DOMAIN_MOVE_UNCHANGED_CHANGED",
  );

  const folded = runFrontDoor([
    ...move,
    "--fold",
    "src/old-thing.ts=src/thing/command.ts",
  ]);
  expect(`${folded.stdout}\n${folded.stderr}`).toContain(
    `No non-import test line changed since ${base}.`,
  );
  expect(folded.exitCode).toBe(0);

  const kept = runFrontDoor([
    ...move,
    "--fold",
    "src/caller.ts=src/thing/command.ts",
  ]);
  const keptOutput = `${kept.stdout}\n${kept.stderr}`;
  expect(kept.exitCode).toBe(3);
  expect(keptOutput).toContain(
    "--fold src/caller.ts=src/thing/command.ts: src/caller.ts is not deleted since the merge base. Repair:",
  );
  expect(keptOutput).toContain("DOMAIN_MOVE_UNCHANGED_FOLD_REFUSED");
});

test("move:unchanged judges a rewrapped rename in a real repository with its own Biome and names Biome's absence", async () => {
  const root = await initRepo();
  const pathRef = (call: string) =>
    `import { run } from "./run.ts";\n\ntest("names file", () => {\n${call}\n});\n`;
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    pathRef('  run("src/old-thing.ts", x);'),
  );
  git(root, ["add", "tests/path-ref.test.ts"]);
  git(root, ["commit", "-m", "test: add path reference fixture"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  await mkdir(join(root, "src/thing"), { recursive: true });
  await rm(join(root, "src/old-thing.ts"));
  await writeFile(
    join(root, "src/thing/thing.ts"),
    "export const value = 1;\n",
  );
  await writeFile(
    join(root, "tests/path-ref.test.ts"),
    pathRef('  run(\n    "src/thing/thing.ts", x);'),
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/thing/thing.ts",
    "tests/path-ref.test.ts",
  ]);
  git(root, ["commit", "-m", "refactor: rename old-thing and rewrap its call"]);

  const shim = join(root, "node_modules/.bin/biome");
  const noBiome = runFrontDoor(["move", "unchanged", base, "--root", root]);
  expect(noBiome.exitCode).toBe(3);
  expect(`${noBiome.stdout}\n${noBiome.stderr}`).toContain(
    `tests/path-ref.test.ts: not judged: Biome could not format tests/path-ref.test.ts: ${shim} is missing. Repair: run bun install`,
  );

  await symlink(join(ROOT, "node_modules"), join(root, "node_modules"));
  await copyFile(join(ROOT, "biome.json"), join(root, "biome.json"));
  expect(await checkMoveUnchanged(root, base)).toEqual({
    kind: "unchanged",
    mergeBase: base,
  });
});

test("checkMoveUnchanged returns a git-failed refusal when reading src renames fails", async () => {
  const failed = await checkMoveUnchanged("/fake-root", "main", {
    ...checkoutSeams,
    runGit: (_cwd, args) => {
      if (args[0] === "merge-base") {
        return {
          exitCode: 0,
          signalCode: null,
          stdout: "abc1234\n",
          stderr: "",
        };
      }
      if (args.includes("src")) {
        return {
          exitCode: 128,
          signalCode: null,
          stdout: "",
          stderr: "fatal: bad src diff",
        };
      }
      return { exitCode: 0, signalCode: null, stdout: "", stderr: "" };
    },
  });

  expect(failed).toEqual({
    kind: "git-failed",
    detail: "fatal: bad src diff",
  });
});

test("checkMoveUnchanged returns a git-failed refusal when reading deletions for a declared fold fails", async () => {
  const failed = await checkMoveUnchanged(
    "/fake-root",
    "main",
    {
      ...checkoutSeams,
      runGit: (_cwd, args) => {
        if (args[0] === "merge-base") {
          return {
            exitCode: 0,
            signalCode: null,
            stdout: "abc1234\n",
            stderr: "",
          };
        }
        if (args.includes("--diff-filter=D")) {
          return {
            exitCode: 128,
            signalCode: null,
            stdout: "",
            stderr: "fatal: bad deletion diff",
          };
        }
        return { exitCode: 0, signalCode: null, stdout: "", stderr: "" };
      },
    },
    { folds: ["src/old-thing.ts=src/thing/command.ts"] },
  );

  expect(failed).toEqual({
    kind: "git-failed",
    detail: "fatal: bad deletion diff",
  });
});
