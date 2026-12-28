import { afterAll, expect, test } from "bun:test";
import {
  chmodSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { processWatchdog } from "../../support/process.ts";
import {
  emptyFolder,
  fixtureRepository,
  runFixtureGit,
  runInFixture,
  gitOutcome,
  removeFixtureTrees,
  repository,
  writeRecordedHits,
} from "./fixture-tree.ts";
import { write } from "../../support/fixture-files.ts";

afterAll(removeFixtureTrees);

async function installCommitHook(tree: string): Promise<string> {
  symlinkSync(join(repository, "node_modules"), join(tree, "node_modules"));
  await runFixtureGit(tree, "config", "core.hooksPath", ".githooks");
  return tree;
}

async function treeWithCommitHook(): Promise<string> {
  return installCommitHook(await fixtureRepository());
}

async function commitCount(tree: string): Promise<string> {
  const { stdout } = await gitOutcome(tree, "rev-list", "--count", "HEAD");
  return stdout.trim();
}

function withoutPassingChecks(stderr: string): string {
  return stderr
    .split("\n")
    .filter(
      (line) =>
        line !==
          "check:file-size: scanned 1 staged UTF-8 text files (limit 5000 tokens)." &&
        !/^Formatted 1 file in \S+\. No fixes applied\.$/.test(line),
    )
    .join("\n");
}

async function commitNew(tree: string, path: string) {
  write(tree, path, "notes\n");
  await runFixtureGit(tree, "add", "--", path);
  const commit = await gitOutcome(tree, "commit", "--quiet", "-m", "notes");
  return {
    exit: commit.exit,
    stderr: withoutPassingChecks(commit.stderr),
    committed: (await commitCount(tree)) === "2",
  };
}

test(
  "PC.a a staged new file whose name is refused stops the commit, naming the cause and the repair",
  async () => {
    const tree = await treeWithCommitHook();
    expect(await commitNew(tree, "docs/mutation-notes.md")).toEqual({
      exit: 1,
      stderr: [
        'docs/mutation-notes.md uses "mutation", which GLOSSARY.md lists under Avoid for "Planted fault". Repair: Look in the glossary first; rename it with "Planted fault". (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#avoid-word)',
        "pre-commit: the names check failed on the staged names (above). Repair: rename each name it lists as its line says, using git mv so the old name leaves the commit too, and commit again. Done when bun run check:names --staged passes.",
        "",
      ].join("\n"),
      committed: false,
    });
  },
  processWatchdog(7),
);

test(
  "PC.b a staged new file whose recorded hit is only an unstaged edit stops the commit",
  async () => {
    const tree = await treeWithCommitHook();
    writeRecordedHits(tree, [
      { path: "docs/host.md", word: "host", reason: "fixture" },
    ]);
    expect(await commitNew(tree, "docs/host.md")).toEqual({
      exit: 1,
      stderr: [
        'docs/host.md uses "host" with no qualifier. Repair: Look in the glossary first; add a word that says which host it is. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#qualify-word)',
        "pre-commit: the names check failed on the staged names (above). Repair: rename each name it lists as its line says, using git mv so the old name leaves the commit too, and commit again. Done when bun run check:names --staged passes.",
        "",
      ].join("\n"),
      committed: false,
    });
  },
  processWatchdog(7),
);

test(
  "a staged new file with a clean name is committed",
  async () => {
    const tree = await treeWithCommitHook();
    expect(await commitNew(tree, "docs/planted-fault-notes.md")).toMatchObject({
      exit: 0,
      committed: true,
    });
  },
  processWatchdog(7),
);

const sourcePath = "src/index.ts";
const initialSource = "export const value: number = 1;\n";
const configPath = "tsconfig.base.json";
const initialConfig = '{\n\t"compilerOptions": { "types": [] }\n}\n';

async function treeWithStagedTypeCheck(): Promise<string> {
  const tree = await fixtureRepository();
  write(
    tree,
    "eslint.config.mjs",
    'import { parser } from "typescript-eslint";\n\nexport default [{ files: ["**/*.ts"], languageOptions: { parser } }];\n',
  );
  write(
    tree,
    "tsconfig.json",
    '{\n\t"extends": "./tsconfig.base.json",\n\t"files": ["src/index.ts"]\n}\n',
  );
  write(tree, configPath, initialConfig);
  write(tree, sourcePath, initialSource);
  await runFixtureGit(
    tree,
    "add",
    "--",
    "eslint.config.mjs",
    "tsconfig.json",
    configPath,
    sourcePath,
  );
  await runFixtureGit(tree, "commit", "--quiet", "-m", "types");
  return installCommitHook(tree);
}

async function expectTypeRefusal(tree: string, diagnostic: string | RegExp) {
  const refused = await gitOutcome(tree, "commit", "--quiet", "-m", "value");
  expect(refused.exit).toBe(1);
  expect(refused.stderr).toContain(
    "pre-commit: TypeScript rejected the staged tree (above). Repair: fix the type errors and stage the repaired files. Done when git commit passes the staged type check.",
  );
  expect(stripVTControlCharacters(refused.stderr)).toMatch(diagnostic);
  expect(await commitCount(tree)).toBe("2");
}

test(
  "PC.c the pre-commit type check uses the staged contents of a partially staged file",
  async () => {
    const tree = await treeWithStagedTypeCheck();
    const valid = "export const value: number = 2;\n";
    const invalid = 'export const value: number = "one";\n';
    write(tree, sourcePath, invalid);
    await runFixtureGit(tree, "add", "--", sourcePath);
    write(tree, sourcePath, valid);

    await expectTypeRefusal(
      tree,
      "error TS2322: Type 'string' is not assignable to type 'number'.",
    );
    expect(await gitOutcome(tree, "show", `:${sourcePath}`)).toMatchObject({
      exit: 0,
      stdout: invalid,
    });

    await runFixtureGit(tree, "add", "--", sourcePath);
    write(tree, sourcePath, invalid);
    await runFixtureGit(tree, "commit", "--quiet", "-m", "value");
    expect(await gitOutcome(tree, "show", `HEAD:${sourcePath}`)).toMatchObject({
      exit: 0,
      stdout: valid,
    });
    expect(await Bun.file(join(tree, sourcePath)).text()).toBe(invalid);
  },
  processWatchdog(13),
);

test(
  "PC.d a staged compiler config change triggers the staged type check",
  async () => {
    const tree = await treeWithStagedTypeCheck();
    const invalid =
      '{\n\t"compilerOptions": { "types": ["staged-config-probe"] }\n}\n';
    write(tree, configPath, invalid);
    await runFixtureGit(tree, "add", "--", configPath);
    write(tree, configPath, initialConfig);

    await expectTypeRefusal(
      tree,
      "error TS2688: Cannot find type definition file for 'staged-config-probe'.",
    );
    expect(await gitOutcome(tree, "show", `:${configPath}`)).toMatchObject({
      exit: 0,
      stdout: invalid,
    });
  },
  processWatchdog(10),
);

test(
  "PC.e a staged source removal triggers the staged type check",
  async () => {
    const tree = await treeWithStagedTypeCheck();
    await runFixtureGit(tree, "rm", "--", sourcePath);
    write(tree, sourcePath, initialSource);

    await expectTypeRefusal(
      tree,
      /error TS6053: File '.*\/src\/index\.ts' not found\./,
    );
    expect(
      await gitOutcome(tree, "diff", "--cached", "--name-status"),
    ).toMatchObject({
      exit: 0,
      stdout: `D\t${sourcePath}\n`,
    });
  },
  processWatchdog(10),
);

async function treeForCommitIndex(
  hookSource:
    | ".githooks/pre-commit"
    | "generated-repository/settings/.githooks/pre-commit" = ".githooks/pre-commit",
): Promise<string> {
  const tree = await treeWithStagedTypeCheck();
  if (hookSource !== ".githooks/pre-commit") {
    const hookText = readFileSync(join(repository, hookSource), "utf8");
    const hookPath = join(tree, ".githooks/pre-commit");
    writeFileSync(hookPath, hookText);
    chmodSync(hookPath, 0o755);
    for (const file of [
      "branch-base.ts",
      "check-fallow-gate.ts",
      "fallow-audit-report.ts",
      "fallow-entry-moves.ts",
      "fallow-installed-packages.ts",
      "fallow-process.ts",
      "fallow-upgrade-allowance.ts",
      "root-file.ts",
    ]) {
      write(
        tree,
        `scripts/${file}`,
        readFileSync(
          join(repository, `generated-repository/scripts/${file}`),
          "utf8",
        ),
      );
    }
  }
  write(
    tree,
    "public-surface.json",
    `${JSON.stringify({ exports: ["src/**/*.ts"], consumedExports: [], importers: [] })}\n`,
  );
  write(tree, "recorded-hits/eslint-suppressions.json", "{}\n");
  write(tree, "docs/notes.md", "notes\n");
  write(tree, "src/other.ts", "export const other: number = 1;\n");
  await runFixtureGit(
    tree,
    "add",
    "--",
    "public-surface.json",
    "recorded-hits/eslint-suppressions.json",
    "docs/notes.md",
    "src/other.ts",
  );
  await runFixtureGit(tree, "commit", "--quiet", "--no-verify", "-m", "extra");
  await runFixtureGit(tree, "update-ref", "refs/remotes/origin/main", "HEAD");
  return tree;
}

test.each([
  ["git commit <path> with avoided symbol mutation", "mutation", false],
  ["git commit -a with avoided symbol mutation", "mutation", true],
  ["git commit <path> with avoided symbol allowlist", "allowlist", false],
  ["git commit -a with avoided symbol allowlist", "allowlist", true],
] as const)(
  "PC.f %s is refused by the names check using Git's commit index",
  async (_label, symbol, commitAll) => {
    const tree = await treeForCommitIndex();
    write(tree, sourcePath, `export const ${symbol}: number = 1;\n`);
    const args = commitAll
      ? ["commit", "--quiet", "-a", "-m", "refused"]
      : ["commit", "--quiet", "-m", "refused", "--", sourcePath];
    const refused = await gitOutcome(tree, ...args);
    expect(refused.exit).toBe(1);
    expect(refused.stderr).toContain(`public declaration "${symbol}"`);
    expect(await commitCount(tree)).toBe("3");
  },
  processWatchdog(10),
);

test(
  "PC.f git commit <clean-path> passes when a refused name is only unstaged or staged in another file",
  async () => {
    const tree = await treeForCommitIndex();
    write(tree, "docs/mutation-notes.md", "bad\n");
    await runFixtureGit(tree, "add", "--", "docs/mutation-notes.md");
    write(tree, sourcePath, "export const mutation: number = 1;\n");
    write(tree, "docs/notes.md", "updated notes\n");

    const committed = await gitOutcome(
      tree,
      "commit",
      "--quiet",
      "-m",
      "clean path",
      "--",
      "docs/notes.md",
    );
    expect(committed.exit).toBe(0);
    expect(await commitCount(tree)).toBe("4");
    expect(await gitOutcome(tree, "show", "HEAD:docs/notes.md")).toMatchObject({
      exit: 0,
      stdout: "updated notes\n",
    });
  },
  processWatchdog(10),
);

test.each([
  [".githooks/pre-commit"],
  ["generated-repository/settings/.githooks/pre-commit"],
] as const)(
  "PC.g %s falls back to staged-copy check on git commit <path> and never writes to index.lock",
  async (hookSource) => {
    const tree = await treeForCommitIndex(hookSource);
    write(tree, "src/other.ts", "export const other: number = 99;\n");
    await runFixtureGit(tree, "add", "--", "src/other.ts");
    const unformatted = "export const value:number=2;\n";
    write(tree, sourcePath, unformatted);

    const refused = await gitOutcome(
      tree,
      "commit",
      "--quiet",
      "-m",
      "unformatted path",
      "--",
      sourcePath,
    );
    expect(refused.exit).toBe(1);
    expect(refused.stderr).toContain("is not Biome-formatted:");
    expect(await commitCount(tree)).toBe("3");
    expect(await Bun.file(join(tree, sourcePath)).text()).toBe(unformatted);

    const formatted = "export const value: number = 2;\n";
    write(tree, sourcePath, formatted);
    const committed = await gitOutcome(
      tree,
      "commit",
      "--quiet",
      "-m",
      "formatted path",
      "--",
      sourcePath,
    );
    expect(committed.exit, committed.stderr).toBe(0);
    expect(await commitCount(tree)).toBe("4");
    expect(
      await gitOutcome(tree, "status", "--porcelain", "--", sourcePath),
    ).toMatchObject({ exit: 0, stdout: "" });
    expect(await gitOutcome(tree, "show", `HEAD:${sourcePath}`)).toMatchObject({
      exit: 0,
      stdout: formatted,
    });
    expect(await gitOutcome(tree, "show", `:${sourcePath}`)).toMatchObject({
      exit: 0,
      stdout: formatted,
    });
    expect(
      await gitOutcome(tree, "status", "--porcelain", "--", "src/other.ts"),
    ).toMatchObject({ exit: 0, stdout: "M  src/other.ts\n" });

    const lockPath = join(tree, ".git/index.lock");
    const customIndex = join(tree, ".git/custom-index");
    expect(
      (
        await runInFixture(["git", "read-tree", "HEAD"], tree, {
          GIT_INDEX_FILE: customIndex,
        })
      ).exit,
    ).toBe(0);
    write(tree, sourcePath, "export const value: number = 3;\n");
    expect(
      (
        await runInFixture(["git", "add", "--", sourcePath], tree, {
          GIT_INDEX_FILE: customIndex,
        })
      ).exit,
    ).toBe(0);
    writeFileSync(lockPath, "sentinel-lock-content");
    const customCommit = await runInFixture(
      ["git", "commit", "--quiet", "-m", "custom index"],
      tree,
      { GIT_INDEX_FILE: customIndex },
    );
    expect(customCommit.exit, customCommit.stderr).toBe(0);
    expect(readFileSync(lockPath, "utf8")).toBe("sentinel-lock-content");
  },
  processWatchdog(15),
);

test.each([
  [".githooks/pre-commit", "direct"],
  ["generated-repository/settings/.githooks/pre-commit", "direct"],
  [".githooks/pre-commit", "symlink"],
  ["generated-repository/settings/.githooks/pre-commit", "symlink"],
] as const)(
  "PC.h %s refuses a commit whose %s GIT_INDEX_FILE sits outside the git folder, naming the index, and leaves HEAD and the real index untouched",
  async (hookSource, mode) => {
    const tree = await treeForCommitIndex(hookSource);
    const externalIndex = join(emptyFolder(), "external-index");
    expect(
      (
        await runInFixture(["git", "read-tree", "HEAD"], tree, {
          GIT_INDEX_FILE: externalIndex,
        })
      ).exit,
    ).toBe(0);
    write(tree, sourcePath, "export const value:number=2;\n");
    expect(
      (
        await runInFixture(["git", "add", "--", sourcePath], tree, {
          GIT_INDEX_FILE: externalIndex,
        })
      ).exit,
    ).toBe(0);
    const indexPath =
      mode === "symlink"
        ? join(tree, ".git/linked-external-index")
        : externalIndex;
    if (mode === "symlink") symlinkSync(externalIndex, indexPath);
    const before = await commitCount(tree);

    const committed = await runInFixture(
      ["git", "commit", "--quiet", "-m", "external index"],
      tree,
      { GIT_INDEX_FILE: indexPath },
    );
    const gitFolder = realpathSync(join(tree, ".git"));
    expect(committed.exit, committed.stderr).toBe(1);
    expect(committed.stderr).toContain(
      `GIT_INDEX_FILE ${JSON.stringify(indexPath)} resolves to ${realpathSync(externalIndex)}, outside the git folder ${gitFolder}. Repair: point GIT_INDEX_FILE at an index file inside ${gitFolder}, or unset GIT_INDEX_FILE to check the default index. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md)\n`,
    );
    expect(await commitCount(tree)).toBe(before);
    expect(await gitOutcome(tree, "show", `:${sourcePath}`)).toMatchObject({
      exit: 0,
      stdout: initialSource,
    });
  },
  processWatchdog(13),
);
