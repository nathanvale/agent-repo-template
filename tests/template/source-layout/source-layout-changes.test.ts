import { afterEach, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkMoveUnchanged,
  checkoutSeams,
  findPathsNaming,
} from "../../../src/source-layout/source-layout.ts";
import { gitEnv, inherited } from "../../support/git-fixture.ts";
import { diffFindings } from "../../support/move-unchanged-fixture.ts";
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
    env: { ...inherited(), ...gitEnv },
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
  const root = testFolder("source-layout-changes-");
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
    env: { ...inherited(), ...gitEnv },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

test("the move check reports trailing assertions on static imports, dynamic imports, and from comments", async () => {
  const diff = [
    "diff --git a/tests/smuggled.test.ts b/tests/smuggled.test.ts",
    "--- a/tests/smuggled.test.ts",
    "+++ b/tests/smuggled.test.ts",
    "@@ -1,3 +1,3 @@",
    '-import { expect } from "bun:test"; expect(1).toBe(1);',
    '+import { expect } from "bun:test"; expect(1).toBe(2);',
    '-import("../src/old-thing.ts").then(() => expect(1).toBe(1));',
    '+import("../src/thing/thing.ts").then(() => expect(1).toBe(2));',
    '-// from "old.ts";',
    '+// changed from "new.ts";',
  ].join("\n");

  expect(await diffFindings(diff)).toEqual([
    {
      file: "tests/smuggled.test.ts",
      line: '-import { expect } from "bun:test"; expect(1).toBe(1);',
    },
    {
      file: "tests/smuggled.test.ts",
      line: '+import { expect } from "bun:test"; expect(1).toBe(2);',
    },
    {
      file: "tests/smuggled.test.ts",
      line: '-import("../src/old-thing.ts").then(() => expect(1).toBe(1));',
    },
    {
      file: "tests/smuggled.test.ts",
      line: '+import("../src/thing/thing.ts").then(() => expect(1).toBe(2));',
    },
    {
      file: "tests/smuggled.test.ts",
      line: '-// from "old.ts";',
    },
    {
      file: "tests/smuggled.test.ts",
      line: '+// changed from "new.ts";',
    },
  ]);
});

test("property: the move check exempts pure static import/export-from and reports smuggled code or comments", async () => {
  const cases = Array.from({ length: 6 }, (_, index) => ({
    file: `tests/gen-${index}/case.test.ts`,
    validStaticImport: `+import { fn${index} } from "../src/sub-${index}/mod.ts";`,
    validStaticExport: `+export { fn${index} } from "../src/sub-${index}/mod.ts";`,
    smuggledTrailing: `+import { fn${index} } from "../src/sub-${index}/mod.ts"; expect(${index}).toBe(${index + 1});`,
    dynamicImport: `+import("../src/sub-${index}/mod.ts").then(() => expect(${index}).toBe(0));`,
    commentFrom: `+// note ${index} from "../src/sub-${index}/mod.ts";`,
  }));

  const diff = cases
    .map((entry) =>
      [
        `diff --git a/${entry.file} b/${entry.file}`,
        `--- a/${entry.file}`,
        `+++ b/${entry.file}`,
        "@@ -1,5 +1,5 @@",
        entry.validStaticImport,
        entry.validStaticExport,
        entry.smuggledTrailing,
        entry.dynamicImport,
        entry.commentFrom,
      ].join("\n"),
    )
    .join("\n");

  expect(await diffFindings(diff)).toEqual(
    cases.flatMap((entry) => [
      { file: entry.file, line: entry.smuggledTrailing },
      { file: entry.file, line: entry.dynamicImport },
      { file: entry.file, line: entry.commentFrom },
    ]),
  );
});

test("checkMoveUnchanged reports an assertion moved between different hunks of the same file when a rename is present", async () => {
  const root = await initRepo();
  await writeFile(
    join(root, "tests/old-thing.test.ts"),
    [
      'import { expect, test } from "bun:test";',
      'import { value } from "../src/old-thing.ts";',
      "",
      'test("first", () => {',
      "  expect(value).toBe(1);",
      "});",
      "",
      'test("second", () => {',
      "  const ok = true;",
      "  expect(ok).toBe(true);",
      "});",
      "",
    ].join("\n"),
  );
  git(root, ["add", "tests/old-thing.test.ts"]);
  git(root, ["commit", "-m", "test: two tests in one file"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-b", "cross-hunk-move"]);

  await mkdir(join(root, "src/thing"), { recursive: true });
  await rm(join(root, "src/old-thing.ts"));
  await writeFile(
    join(root, "src/thing/thing.ts"),
    "export const value = 1;\n",
  );
  await writeFile(
    join(root, "tests/old-thing.test.ts"),
    [
      'import { expect, test } from "bun:test";',
      'import { value } from "../src/thing/thing.ts";',
      "",
      'test("first", () => {',
      "});",
      "",
      'test("second", () => {',
      "  const ok = true;",
      "  expect(ok).toBe(true);",
      "  expect(value).toBe(1);",
      "});",
      "",
    ].join("\n"),
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/thing/thing.ts",
    "tests/old-thing.test.ts",
  ]);
  git(root, [
    "commit",
    "-m",
    "refactor: rename src and move assertion across hunks",
  ]);

  expect(await checkMoveUnchanged(root, base)).toEqual({
    kind: "changed",
    mergeBase: base,
    findings: [
      { file: "tests/old-thing.test.ts", line: "-  expect(value).toBe(1);" },
      { file: "tests/old-thing.test.ts", line: "+  expect(value).toBe(1);" },
    ],
    fileRefusals: [],
  });
});

test("checkMoveUnchanged checks planted-fault records and patches: pure path updates pass, title edits fail", async () => {
  const root = await initRepo();
  await mkdir(join(root, "tests/planted-faults/fault-records"), {
    recursive: true,
  });
  await mkdir(join(root, "tests/planted-faults/patches"), {
    recursive: true,
  });
  await writeFile(
    join(root, "tests/planted-faults/fault-records/sample.json"),
    `${JSON.stringify(
      {
        id: "sample",
        patch: "tests/planted-faults/patches/sample.patch",
        testFile: "tests/old-thing.test.ts",
        title: "^check in src/old-thing\\.ts$",
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(root, "tests/planted-faults/patches/sample.patch"),
    [
      "diff --git a/src/old-thing.ts b/src/old-thing.ts",
      "--- a/src/old-thing.ts",
      "+++ b/src/old-thing.ts",
      "@@ -1 +1 @@",
      "-export const value = 1;",
      "+export const value = 2;",
      "",
    ].join("\n"),
  );
  git(root, [
    "add",
    "tests/planted-faults/fault-records/sample.json",
    "tests/planted-faults/patches/sample.patch",
  ]);
  git(root, ["commit", "-m", "test: add planted-fault fixture"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-b", "planted-fault-move"]);

  await mkdir(join(root, "src/thing"), { recursive: true });
  await rm(join(root, "src/old-thing.ts"));
  await writeFile(
    join(root, "src/thing/thing.ts"),
    "export const value = 1;\n",
  );
  await writeFile(
    join(root, "tests/planted-faults/fault-records/sample.json"),
    `${JSON.stringify(
      {
        id: "sample",
        patch: "tests/planted-faults/patches/sample.patch",
        testFile: "tests/old-thing.test.ts",
        title: "^check in src/thing/thing\\.ts$",
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(root, "tests/planted-faults/patches/sample.patch"),
    [
      "diff --git a/src/thing/thing.ts b/src/thing/thing.ts",
      "--- a/src/thing/thing.ts",
      "+++ b/src/thing/thing.ts",
      "@@ -1 +1 @@",
      "-export const value = 1;",
      "+export const value = 2;",
      "",
    ].join("\n"),
  );
  git(root, [
    "add",
    "src/old-thing.ts",
    "src/thing/thing.ts",
    "tests/planted-faults/fault-records/sample.json",
    "tests/planted-faults/patches/sample.patch",
  ]);
  git(root, ["commit", "-m", "refactor: pure path update in planted faults"]);

  expect(await checkMoveUnchanged(root, base)).toEqual({
    kind: "unchanged",
    mergeBase: base,
  });

  await writeFile(
    join(root, "tests/planted-faults/fault-records/sample.json"),
    `${JSON.stringify(
      {
        id: "sample",
        patch: "tests/planted-faults/patches/sample.patch",
        testFile: "tests/old-thing.test.ts",
        title: "^mutated title in src/thing/thing\\.ts$",
      },
      null,
      2,
    )}\n`,
  );
  git(root, ["add", "tests/planted-faults/fault-records/sample.json"]);
  git(root, ["commit", "-m", "test: mutate fault record title"]);

  const mutated = await checkMoveUnchanged(root, base);
  expect(mutated.kind).toBe("changed");
  if (mutated.kind === "changed") {
    expect(mutated.findings).toEqual([
      {
        file: "tests/planted-faults/fault-records/sample.json",
        line: '-  "title": "^check in src/old-thing\\\\.ts$"',
      },
      {
        file: "tests/planted-faults/fault-records/sample.json",
        line: '+  "title": "^mutated title in src/thing/thing\\\\.ts$"',
      },
    ]);
  }
});

test("checkMoveUnchanged reports changed binary fixtures under tests/", async () => {
  const root = await initRepo();
  await writeFile(
    join(root, "tests/fixture.bin"),
    new Uint8Array([0, 1, 2, 3, 255]),
  );
  git(root, ["add", "tests/fixture.bin"]);
  git(root, ["commit", "-m", "test: add binary fixture"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["checkout", "-b", "binary-edit"]);

  await writeFile(
    join(root, "tests/fixture.bin"),
    new Uint8Array([0, 1, 2, 4, 255]),
  );
  git(root, ["add", "tests/fixture.bin"]);
  git(root, ["commit", "-m", "test: edit binary fixture"]);

  const outcome = await checkMoveUnchanged(root, base);
  expect(outcome.kind).toBe("changed");
  if (outcome.kind === "changed") {
    expect(outcome.findings).toEqual([
      {
        file: "tests/fixture.bin",
        line: "Binary files a/tests/fixture.bin and b/tests/fixture.bin differ",
      },
    ]);
  }

  const binaryPatch = [
    "diff --git a/tests/fixture.bin b/tests/fixture.bin",
    "index 1111111..2222222 100644",
    "GIT binary patch",
    "literal 5",
    "McmZQzU|<0R00031",
  ].join("\n");
  expect(await diffFindings(binaryPatch)).toEqual([
    { file: "tests/fixture.bin", line: "GIT binary patch" },
  ]);
});

test("findPathsNaming and checkMoveUnchanged ignore GIT_DIR from parent environment", async () => {
  const targetRepo = await initRepo();
  const base = git(targetRepo, ["rev-parse", "HEAD"]);
  const otherRepo = testFolder("source-layout-other-");
  created.push(otherRepo);
  git(otherRepo, ["init", "-b", "main"]);
  await writeFile(join(otherRepo, "other.txt"), "unrelated\n");
  git(otherRepo, ["add", "other.txt"]);
  git(otherRepo, ["commit", "-m", "chore: other repo"]);

  const previousGitDir = process.env.GIT_DIR;
  process.env.GIT_DIR = join(otherRepo, ".git");
  try {
    expect(findPathsNaming(targetRepo, "src/old-thing.ts")).toEqual({
      kind: "ok",
      needle: "src/old-thing.ts",
      paths: ["README.md", "src/caller.ts", "tests/old-thing.test.ts"],
    });
    expect(await checkMoveUnchanged(targetRepo, base)).toEqual({
      kind: "unchanged",
      mergeBase: base,
    });
  } finally {
    if (previousGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = previousGitDir;
  }
});

test("findPathsNaming finds regex-escaped fault records, normalises backslashes, and refuses empty normalised paths", async () => {
  const escaped = findPathsNaming(ROOT, "src/setup/setup.ts");
  expect(escaped.kind).toBe("ok");
  if (escaped.kind === "ok") {
    expect(escaped.paths).toContain(
      "tests/planted-faults/fault-records/26c4d94-eslint-config-inline.json",
    );
  }

  const backslashes = findPathsNaming(ROOT, "src\\setup\\setup.ts");
  expect(backslashes.kind).toBe("ok");
  if (backslashes.kind === "ok") {
    expect(backslashes.needle).toBe("src/setup/setup.ts");
    expect(backslashes.paths).toContain(
      "tests/planted-faults/fault-records/26c4d94-eslint-config-inline.json",
    );
  }

  const root = await initRepo();
  const empty = findPathsNaming(root, "./");
  expect(empty.kind).toBe("invalid-path");
  if (empty.kind === "invalid-path") {
    expect(empty.detail).toContain("Repair:");
  }

  const cli = runFrontDoor(["paths", "naming", "./", "--root", root]);
  expect(cli.exitCode, `${cli.stderr}${cli.stdout}`).toBe(3);
  expect(`${cli.stdout}\n${cli.stderr}`).toContain("Repair:");
});

test("checkMoveUnchanged returns git-failed for malformed -z --name-status output", async () => {
  const malformedOutputs = [
    "R100\0src/old.ts\0",
    "R100\0src/old.ts\0src/new.ts",
    "R100\0src/old.ts\0src/new.ts\0extra\0",
  ];
  for (const malformed of malformedOutputs) {
    const result = await checkMoveUnchanged("/fake-root", "main", {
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
            exitCode: 0,
            signalCode: null,
            stdout: malformed,
            stderr: "",
          };
        }
        return { exitCode: 0, signalCode: null, stdout: "", stderr: "" };
      },
    });
    expect(result.kind).toBe("git-failed");
  }
});
