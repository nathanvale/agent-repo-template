import { describe, expect, test } from "bun:test";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type Finished,
  type GatePlan,
  planGate,
  runFallowGate,
} from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitResult,
  initRepository,
} from "../../support/git-fixture.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const cleanTest = `import { expect, test } from "bun:test";
import { one } from "./index.ts";
test("one", () => {
  expect(one).toBe(1);
});
test("two", () => {
  expect(one + 1).toBe(2);
});
`;
const skip = ["test", "skip"].join(".");
const skippedTest = cleanTest.replace('test("two"', `${skip}("two"`);
const suppressed =
  "// fallow-ignore-next-line unused-export\nexport const extra = 2;\n";

function fixture(withRemote = true): string {
  const root = folder("fallow-gate-");
  initRepository(root);
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  commitIn(root, "base", {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": `${JSON.stringify({ name: "fixture", private: true, type: "module", main: "src/index.ts" })}\n`,
    ".fallowrc.json": `${JSON.stringify({ rules: { "weakened-tests": "error", "added-suppression": "error" }, audit: { gate: "all" } })}\n`,
    "src/index.ts": "export const one = 1;\n",
    "src/index.test.ts": cleanTest,
  });
  if (withRemote) git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

async function run(
  root: string,
  args: string[] = [],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<{ done: Finished; said: string[] }> {
  const said: string[] = [];
  const done = await runFallowGate(args, root, (line) => said.push(line), env);
  return { done, said };
}

function templateRecord(digit: string): string {
  return `${JSON.stringify({ templateRevision: digit.repeat(40) })}\n`;
}

function fallowConfig(
  ignorePatterns: readonly string[],
  extraRules: Readonly<Record<string, string>> = {},
): string {
  const config: Record<string, unknown> = {
    rules: {
      "weakened-tests": "error",
      "added-suppression": "error",
      ...extraRules,
    },
    audit: { gate: "all" },
  };
  if (ignorePatterns.length > 0) config.ignorePatterns = [...ignorePatterns];
  return `${JSON.stringify(config)}\n`;
}

function envWithoutUpgradeAllowance(): Record<string, string | undefined> {
  const cleanEnv = { ...process.env };
  delete cleanEnv.TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS;
  return cleanEnv;
}

function worktrees(root: string): number {
  return git(root, "worktree", "list").split("\n").length;
}

const output = (done: Finished) => `${done.stderr}${done.stdout}`;

function expectCode(done: Finished, code: number): void {
  expect(done.code, output(done)).toBe(code);
}

describe("the Fallow gate against the merge base", () => {
  test("a usage mistake exits 2 and names the usage", async () => {
    const { done } = await run(fixture(), ["--base"]);
    expect(done.code, output(done)).toBe(2);
    expect(done.stderr).toContain(
      "Usage: bun run quality:fallow:gate [--staged]",
    );
  });

  test("a clean branch passes", async () => {
    expectCode((await run(fixture())).done, 0);
  });

  test("a weakened test fails", async () => {
    const root = fixture();
    commitIn(root, "skip a test", { "src/index.test.ts": skippedTest });
    const { done } = await run(root);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
  });

  test("an added suppression fails", async () => {
    const root = fixture();
    commitIn(root, "suppress a finding", {
      "src/index.ts": `export const one = 1;\n${suppressed}`,
    });
    const { done } = await run(root);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("added-suppression");
  });

  test("a branch whose upstream already holds the finding still reports it", async () => {
    const root = fixture();
    git(root, "switch", "--quiet", "-c", "feature");
    commitIn(root, "skip a test", { "src/index.test.ts": skippedTest });
    git(root, "update-ref", "refs/remotes/origin/feature", "HEAD");
    git(root, "config", "branch.feature.remote", "origin");
    git(root, "config", "branch.feature.merge", "refs/heads/feature");
    commitIn(root, "unrelated change", { "notes.txt": "a note\n" });
    const { done } = await run(root);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
  });

  test("with no origin/main it compares with HEAD, says so once, and passes", async () => {
    const root = fixture(false);
    const { done, said } = await run(root);
    expect(done.code, output(done)).toBe(0);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("origin/main is missing");
    expect(said[0]).toContain("compares with HEAD only");
  });

  test("with no origin/main it still reports a weakened test in the working tree", async () => {
    const root = fixture(false);
    write(root, "src/index.test.ts", skippedTest);
    expectCode((await run(root)).done, 1);
  });

  test("a history that shares nothing with origin/main exits 2 with a repair", async () => {
    const root = fixture();
    git(root, "switch", "--quiet", "--orphan", "unrelated");
    commitIn(root, "unrelated root", { "other.txt": "other\n" });
    const { done } = await run(root);
    expect(done.code, output(done)).toBe(2);
    expect(done.stderr).toContain("shares no history");
    expect(done.stderr).toContain("Repair:");
  });

  test("a missing Fallow binary exits 2 and names the install", async () => {
    const bare = folder("fallow-gate-bare-");
    initRepository(bare);
    commitIn(bare, "base", { "package.json": "{}\n" });
    git(bare, "update-ref", "refs/remotes/origin/main", "HEAD");
    const { done } = await run(bare);
    expect(done.code, output(done)).toBe(2);
    expect(done.stderr).toContain("bun install --frozen-lockfile");
  });
});

describe("the Fallow gate on the staged tree", () => {
  test("a staged weakened test fails and leaves no temporary worktree", async () => {
    const root = fixture();
    write(root, "src/index.test.ts", skippedTest);
    git(root, "add", "--", "src/index.test.ts");
    const { done } = await run(root, ["--staged"]);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(worktrees(root)).toBe(1);
  });

  test("an unstaged weakened test is not read", async () => {
    const root = fixture();
    write(root, "src/index.test.ts", skippedTest);
    expectCode((await run(root, ["--staged"])).done, 0);
  });

  test("a merge of origin/main is not blamed for main's own lines", async () => {
    const root = fixture();
    git(root, "switch", "--quiet", "-c", "feature");
    commitIn(root, "feature change", { "notes.txt": "a note\n" });
    git(root, "switch", "--quiet", "main");
    commitIn(root, "main skips a test", { "src/index.test.ts": skippedTest });
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(root, "switch", "--quiet", "feature");
    git(root, "merge", "--quiet", "--no-commit", "--no-ff", "main");
    const merging = gitResult(root, "rev-parse", "--verify", "MERGE_HEAD");
    expect(
      merging.exitCode,
      `${merging.stderr.toString()}${merging.stdout.toString()}`,
    ).toBe(0);
    expectCode((await run(root, ["--staged"])).done, 0);
  });

  test("with no origin/main it audits the staged changes against HEAD and says so", async () => {
    const root = fixture(false);
    write(root, "src/index.test.ts", skippedTest);
    git(root, "add", "--", "src/index.test.ts");
    const { done, said } = await run(root, ["--staged"]);
    expect(done.code, output(done)).toBe(1);
    expect(said).toHaveLength(1);
  });

  test("a non-upgrade change that adds an ignorePatterns entry is refused by weakened-tests", async () => {
    const root = fixture();
    write(root, ".fallowrc.json", fallowConfig([".turbo/**"]));
    const { done } = await run(root);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(done.stdout).toContain(".turbo/**");
    git(root, "add", "--", ".fallowrc.json");
    const staged = await run(root, ["--staged"]);
    expect(staged.done.code, output(staged.done)).toBe(1);
    expect(staged.done.stdout).toContain("weakened-tests");
    expect(staged.done.stdout).toContain(".turbo/**");
  });

  test("during a Template upgrade only template-added ignorePatterns entries pass and any unlisted entry is still refused", async () => {
    const root = fixture();
    const upgradeEnv = {
      ...process.env,
      TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify([".turbo/**"]),
    };
    write(root, ".fallowrc.json", fallowConfig([".turbo/**"]));
    expectCode((await run(root, [], upgradeEnv)).done, 0);
    write(root, ".fallowrc.json", fallowConfig([".turbo/**", ".secret/**"]));
    const unlisted = await run(root, [], upgradeEnv);
    expect(unlisted.done.code, output(unlisted.done)).toBe(1);
    expect(unlisted.done.stdout).toContain(".secret/**");
  });

  test("during a Template upgrade an allowed ignorePatterns entry plus a new unused export still fails", async () => {
    const root = fixture();
    const upgradeEnv = {
      ...process.env,
      TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify([".turbo/**"]),
    };
    write(
      root,
      ".fallowrc.json",
      fallowConfig([".turbo/**"], { "unused-exports": "error" }),
    );
    write(
      root,
      "src/lib.ts",
      "export const used = 1;\nexport const extraUnused = 2;\n",
    );
    write(
      root,
      "src/index.ts",
      'import { used } from "./lib.ts";\nexport const one = used;\n',
    );
    const { done } = await run(root, [], upgradeEnv);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("extraUnused");
  });
});

describe("planning the base", () => {
  test("names the merge base with origin/main and no notice", () => {
    const root = fixture();
    const base = git(root, "rev-parse", "HEAD");
    commitIn(root, "later", { "notes.txt": "a note\n" });
    const plan: GatePlan = planGate(root, "HEAD");
    expect(plan).toEqual({ base, notice: null });
  });
});

describe("hosted Template upgrade path and git hardening", () => {
  test("hosted path admits entries named by an upgrade commit that moves .template.json and refuses spoofs or unlisted entries", async () => {
    const root = fixture();
    commitIn(root, "add template record", {
      ".template.json": templateRecord("1"),
      ".fallowrc.json": fallowConfig([], { "type-only-dependencies": "error" }),
    });
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    commitIn(
      root,
      "chore(template): upgrade from 1111111 to 2222222\n\nFallow skip-list changes:\n- adds `.turbo/**` to Fallow's skip list\n- relaxes `type-only-dependencies: error -> off` in Fallow's rules\n",
      {
        ".template.json": templateRecord("2"),
        ".fallowrc.json": fallowConfig([".turbo/**"], {
          "type-only-dependencies": "off",
        }),
      },
    );
    const cleanEnv = envWithoutUpgradeAllowance();
    expectCode((await run(root, [], cleanEnv)).done, 0);

    commitIn(
      root,
      "chore(template): attempt to disable diff guard\n\n- relaxes `added-suppression: error -> off` in Fallow's rules\n",
      {
        ".template.json": templateRecord("3"),
        ".fallowrc.json": fallowConfig([".turbo/**"], {
          "added-suppression": "off",
          "type-only-dependencies": "off",
        }),
      },
    );
    const relaxedGuard = await run(root, [], cleanEnv);
    expect(relaxedGuard.done.code, output(relaxedGuard.done)).toBe(1);
    expect(relaxedGuard.done.stdout).toContain("added-suppression");

    commitIn(root, "add unlisted ignore pattern", {
      ".fallowrc.json": fallowConfig([".turbo/**", ".secret/**"], {
        "type-only-dependencies": "off",
      }),
    });
    const unlisted = await run(root, [], cleanEnv);
    expect(unlisted.done.code, output(unlisted.done)).toBe(1);
    expect(unlisted.done.stdout).toContain(".secret/**");

    const spoofRoot = fixture();
    commitIn(spoofRoot, "add template record", {
      ".template.json": templateRecord("1"),
    });
    git(spoofRoot, "update-ref", "refs/remotes/origin/main", "HEAD");
    commitIn(
      spoofRoot,
      "chore: spoof upgrade note\n\n- adds `.turbo/**` to Fallow's skip list\n",
      {
        ".template.json": `${JSON.stringify({ templateRevision: "1".repeat(40), note: "same revision" })}\n`,
        ".fallowrc.json": fallowConfig([".turbo/**"]),
      },
    );
    const spoofed = await run(spoofRoot, [], cleanEnv);
    expect(spoofed.done.code, output(spoofed.done)).toBe(1);
    expect(spoofed.done.stdout).toContain(".turbo/**");
  });

  function upgradeFixture(patterns: readonly string[]): string {
    const root = fixture();
    commitIn(root, "add template record", {
      ".template.json": templateRecord("1"),
    });
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    const lines = patterns.map((p) => `- adds \`${p}\` to Fallow's skip list`);
    commitIn(
      root,
      `chore(template): upgrade from 1111111 to 2222222\n\nFallow skip-list changes:\n${lines.join("\n")}\n`,
      {
        ".template.json": templateRecord("2"),
        ".fallowrc.json": fallowConfig(patterns),
      },
    );
    return root;
  }

  test("staged path admits a follow-up TypeScript change on top of an upgrade commit without the environment variable", async () => {
    const root = upgradeFixture([".turbo/**"]);
    write(root, "src/index.ts", "const base = 1;\nexport const one = base;\n");
    git(root, "add", "--", "src/index.ts");
    expectCode(
      (await run(root, ["--staged"], envWithoutUpgradeAllowance())).done,
      0,
    );
  });

  test("staged path refuses an extra staged ignorePatterns entry that no upgrade commit names", async () => {
    const root = upgradeFixture([".turbo/**"]);
    write(root, ".fallowrc.json", fallowConfig([".turbo/**", ".secret/**"]));
    git(root, "add", "--", ".fallowrc.json");
    const { done } = await run(
      root,
      ["--staged"],
      envWithoutUpgradeAllowance(),
    );
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(done.stdout).toContain(".secret/**");
  });

  test("staged path refuses a spoofed commit that names entries without changing .template.json", async () => {
    const root = fixture();
    commitIn(root, "add template record", {
      ".template.json": templateRecord("1"),
    });
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    commitIn(
      root,
      "chore: spoof upgrade note\n\nFallow skip-list changes:\n- adds `.turbo/**` to Fallow's skip list\n",
      { ".fallowrc.json": fallowConfig([".turbo/**"]) },
    );
    write(root, "src/index.ts", "const base = 1;\nexport const one = base;\n");
    git(root, "add", "--", "src/index.ts");
    const { done } = await run(
      root,
      ["--staged"],
      envWithoutUpgradeAllowance(),
    );
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(done.stdout).toContain(".turbo/**");
  });

  test.each([
    ["a single skip-list pattern", [".turbo/**"], ".unlisted-0/**"],
    [
      "cache and dist skip-list patterns",
      [".cache/**", "dist/**"],
      ".unlisted-1/**",
    ],
    [
      "generated and temp output skip-list patterns",
      [".generated/**", "tmp-out/**"],
      ".unlisted-2/**",
    ],
  ] as const)(
    "staged and check paths agree on %s",
    async (_label, patterns, unlisted) => {
      const cleanEnv = envWithoutUpgradeAllowance();
      const root = upgradeFixture(patterns);
      write(
        root,
        "src/index.ts",
        "const base = 1;\nexport const one = base;\n",
      );
      git(root, "add", "--", "src/index.ts");
      expectCode((await run(root, ["--staged"], cleanEnv)).done, 0);
      expectCode((await run(root, [], cleanEnv)).done, 0);

      write(root, ".fallowrc.json", fallowConfig([...patterns, unlisted]));
      git(root, "add", "--", ".fallowrc.json");
      const staged = (await run(root, ["--staged"], cleanEnv)).done;
      const checked = (await run(root, [], cleanEnv)).done;
      expect(staged.code, output(staged)).toBe(1);
      expect(checked.code, output(checked)).toBe(1);
      expect(staged.stdout).toContain(unlisted);
      expect(checked.stdout).toContain(unlisted);
    },
  );

  test("staged and check paths agree when origin/main is absent", async () => {
    const cleanEnv = envWithoutUpgradeAllowance();
    const noRemote = fixture(false);
    write(noRemote, ".fallowrc.json", fallowConfig([".turbo/**"]));
    git(noRemote, "add", "--", ".fallowrc.json");

    const stagedWithoutEnv = (await run(noRemote, ["--staged"], cleanEnv)).done;
    const checkedWithoutEnv = (await run(noRemote, [], cleanEnv)).done;
    expect(stagedWithoutEnv.code, output(stagedWithoutEnv)).toBe(1);
    expect(checkedWithoutEnv.code, output(checkedWithoutEnv)).toBe(1);
    expect(stagedWithoutEnv.stdout).toContain("weakened-tests");
    expect(checkedWithoutEnv.stdout).toContain("weakened-tests");

    const upgradeEnv = {
      ...cleanEnv,
      TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify([".turbo/**"]),
    };
    expectCode((await run(noRemote, ["--staged"], upgradeEnv)).done, 0);
    expectCode((await run(noRemote, [], upgradeEnv)).done, 0);
  });

  test("scrubs caller GIT_DIR so another repository cannot redirect the gate", async () => {
    const root = fixture();
    commitIn(root, "skip a test", { "src/index.test.ts": skippedTest });
    const other = folder("fallow-gate-other-");
    initRepository(other);
    commitIn(other, "other", { "other.txt": "other\n" });
    git(other, "update-ref", "refs/remotes/origin/main", "HEAD");
    const poisoned = {
      ...process.env,
      GIT_DIR: join(other, ".git"),
      GIT_WORK_TREE: other,
    };
    const { done } = await run(root, [], poisoned);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
  });

  test("pre-commit hooks run the staged Fallow gate for config-only commits", () => {
    for (const hook of [
      ".githooks/pre-commit",
      "generated-repository/settings/.githooks/pre-commit",
    ]) {
      const text = readFileSync(join(repository, hook), "utf8");
      expect(text).toContain(".fallowrc.json");
      expect(text).toContain("package.json");
      expect(text).toContain("tsconfig*.json");
    }
  });
});
