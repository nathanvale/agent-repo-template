import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const skip = ["test", "skip"].join(".");
const shipped: Readonly<Record<string, string>> = {
  "scripts/check-test-counts.ts":
    "generated-repository/scripts/check-test-counts.ts",
  "scripts/branch-changes.ts": "generated-repository/scripts/branch-changes.ts",
  "scripts/strict-text.ts": "generated-repository/scripts/strict-text.ts",
  "scripts/git-environment.ts": "scripts/git-environment.ts",
  "scripts/refusal-entry.ts": "generated-repository/scripts/refusal-entry.ts",
  "tests/support/test-run-report.ts": "tests/support/test-run-report.ts",
};

function testFile(titles: readonly string[], skipped: readonly string[] = []) {
  return [
    'import { test } from "bun:test";',
    ...titles.map((title) => `test(${JSON.stringify(title)}, () => {});`),
    ...skipped.map(
      (title) =>
        `${skip}(${JSON.stringify(`${title} [skip: fixture]`)}, () => {});`,
    ),
    "",
  ].join("\n");
}

async function bunTest(
  cwd: string,
  report: string,
  files: readonly string[] = [],
): Promise<void> {
  mkdirSync(dirname(report), { recursive: true });
  const ran = await spawnBounded(
    [
      process.execPath,
      "test",
      "--reporter=junit",
      `--reporter-outfile=${report}`,
      ...files.map((file) => `./${file}`),
    ],
    { cwd, env: { ...inherited(), NO_COLOR: "1" }, processGroup: true },
  );
  if (ran.exit !== 0)
    throw new Error(`bun test in ${cwd} failed: ${ran.stderr}${ran.stdout}`);
}

type Layout = { readonly packages: readonly string[] };
const onePackage: Layout = { packages: [""] };
const workspace: Layout = { packages: ["packages/alpha", "packages/beta"] };

async function testReports(
  repo: string,
  into: string,
  packages: readonly string[],
  files: readonly string[] = [],
): Promise<void> {
  for (const where of packages)
    await bunTest(
      join(repo, where),
      join(into, where, ".test-results", "junit.xml"),
      files,
    );
}

async function pullRequest(
  layout: Layout,
  main: Record<string, string>,
  change: Record<string, string | null>,
  affected: readonly string[] = layout.packages,
  mainRun: readonly string[] = [],
) {
  const repo = folder("test-counts-repo-");
  initRepository(repo);
  const { sha: base } = commitIn(repo, "chore: main", {
    ...Object.fromEntries(
      Object.entries(shipped).map(([to, from]) => [
        to,
        readFileSync(join(ROOT, from), "utf8"),
      ]),
    ),
    ".gitignore": ".test-results/\n",
    ...main,
  });
  const mainResults = folder("test-counts-main-");
  await testReports(repo, mainResults, layout.packages, mainRun);
  commitIn(repo, "test: the pull request", change);
  await testReports(repo, repo, affected);
  return { repo, base, mainResults };
}

async function checkTestCounts(
  run: { readonly repo: string; readonly base: string },
  env: Readonly<Record<string, string>>,
) {
  const ran = await countRun(run, env);
  return { exit: ran.exit, stderr: ran.stderr };
}

function countRun(
  run: { readonly repo: string; readonly base: string },
  env: Readonly<Record<string, string>>,
) {
  return spawnBounded([process.execPath, "scripts/check-test-counts.ts"], {
    cwd: run.repo,
    env: { ...inherited(), ...gitEnv, BASE: run.base, NO_COLOR: "1", ...env },
    processGroup: true,
  });
}

const mainFiles = {
  "tests/kept.test.ts": testFile(["one", "two"]),
  "tests/shrunk.test.ts": testFile(["one", "two", "three"]),
};

describe("the Hosted check's test count gate on a pull request", () => {
  test(
    "a pull request whose changed test file runs fewer tests than main, with no statement, is refused naming that file",
    async () => {
      const run = await pullRequest(onePackage, mainFiles, {
        "tests/shrunk.test.ts": testFile(["one"], ["two"]),
      });
      const checked = await checkTestCounts(run, {
        MAIN_TEST_RESULTS: run.mainResults,
      });
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toContain(
        "tests/shrunk.test.ts runs 1 test(s) where main",
      );
      expect(checked.stderr).toContain(
        "ran 3: 2 removed test(s) are not stated (0 stated).",
      );
      expect(checked.stderr).toContain(
        'Repair: restore the removed tests, or state each removal in this pull request\'s changeset as a line "Tests removed: <path> <count>: <reason>"',
      );
      expect(checked.stderr).not.toContain("tests/kept.test.ts");
    },
    processWatchdog(4),
  );

  test(
    "a statement that covers fewer tests than the drop is refused, naming the file and its uncovered count",
    async () => {
      const run = await pullRequest(onePackage, mainFiles, {
        "tests/shrunk.test.ts": null,
        ".changeset/drop.md":
          "---\n---\n\nTests removed: tests/shrunk.test.ts 2: two cases moved into kept\n",
      });
      const checked = await checkTestCounts(run, {
        MAIN_TEST_RESULTS: run.mainResults,
      });
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toContain(
        "tests/shrunk.test.ts runs 0 test(s) where main",
      );
      expect(checked.stderr).toContain(
        "ran 3: 1 removed test(s) are not stated (2 stated).",
      );
    },
    processWatchdog(4),
  );

  test(
    "a statement that covers the whole drop passes, and a reasonless statement covers nothing",
    async () => {
      const stated = await pullRequest(onePackage, mainFiles, {
        "tests/shrunk.test.ts": testFile(["one"]),
        ".changeset/drop.md":
          "---\n---\n\nTests removed: tests/shrunk.test.ts 2: the command they covered is gone\n",
      });
      const passed = await checkTestCounts(stated, {
        MAIN_TEST_RESULTS: stated.mainResults,
      });
      const reasonless = await pullRequest(onePackage, mainFiles, {
        "tests/shrunk.test.ts": testFile(["one"]),
        ".changeset/drop.md":
          "---\n---\n\nTests removed: tests/shrunk.test.ts 2:\n",
      });
      const refused = await checkTestCounts(reasonless, {
        MAIN_TEST_RESULTS: reasonless.mainResults,
      });
      expect({ passed, refusedExit: refused.exit }).toEqual({
        passed: { exit: 0, stderr: "" },
        refusedExit: 1,
      });
    },
    processWatchdog(8),
  );

  test(
    "a pull request that adds tests or renames a test file unchanged passes",
    async () => {
      const grown = await pullRequest(onePackage, mainFiles, {
        "tests/shrunk.test.ts": testFile(["one", "two", "three", "four"]),
      });
      const renamed = await pullRequest(onePackage, mainFiles, {
        "tests/shrunk.test.ts": null,
        "tests/moved.test.ts": mainFiles["tests/shrunk.test.ts"],
      });
      expect([
        await checkTestCounts(grown, { MAIN_TEST_RESULTS: grown.mainResults }),
        await checkTestCounts(renamed, {
          MAIN_TEST_RESULTS: renamed.mainResults,
        }),
      ]).toEqual([
        { exit: 0, stderr: "" },
        { exit: 0, stderr: "" },
      ]);
    },
    processWatchdog(8),
  );

  test(
    "a Workspace pull request that affects one package passes, though its own reports hold no other package, and a drop in that package is refused",
    async () => {
      const files = {
        "packages/alpha/tests/alpha.test.ts": testFile(["a1", "a2"]),
        "packages/beta/tests/beta.test.ts": testFile(["b1", "b2"]),
      };
      const kept = await pullRequest(
        workspace,
        files,
        { "packages/beta/tests/beta.test.ts": testFile(["b1", "b2", "b3"]) },
        ["packages/beta"],
      );
      const dropped = await pullRequest(
        workspace,
        files,
        { "packages/beta/tests/beta.test.ts": testFile(["b1"]) },
        ["packages/beta"],
      );
      const refused = await checkTestCounts(dropped, {
        MAIN_TEST_RESULTS: dropped.mainResults,
      });
      expect({
        kept: await checkTestCounts(kept, {
          MAIN_TEST_RESULTS: kept.mainResults,
        }),
        refusedExit: refused.exit,
        named: refused.stderr.startsWith(
          "packages/beta/tests/beta.test.ts runs 1 test(s) where main",
        ),
      }).toEqual({
        kept: { exit: 0, stderr: "" },
        refusedExit: 1,
        named: true,
      });
    },
    processWatchdog(10),
  );

  test(
    "a changed test file that main's reports do not count, though it is on main, is refused with a cause and a Repair, never passing as no drop",
    async () => {
      const run = await pullRequest(
        onePackage,
        mainFiles,
        { "tests/shrunk.test.ts": testFile(["one"]) },
        onePackage.packages,
        ["tests/kept.test.ts"],
      );
      const checked = await checkTestCounts(run, {
        MAIN_TEST_RESULTS: run.mainResults,
      });
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toStartWith(
        `tests/shrunk.test.ts is a test file at main ${run.base.slice(0, 12)}, but main's test reports hold no count for it.`,
      );
      expect(checked.stderr).toContain(
        `Repair: rerun the Hosted check on main at ${run.base} so its test-results artifact holds every shard's report`,
      );
    },
    processWatchdog(4),
  );

  test(
    "a brand-new test file, absent at the base commit, is not a drop and passes",
    async () => {
      const run = await pullRequest(onePackage, mainFiles, {
        "tests/added.test.ts": testFile(["new"]),
      });
      expect(
        await checkTestCounts(run, { MAIN_TEST_RESULTS: run.mainResults }),
      ).toEqual({ exit: 0, stderr: "" });
    },
    processWatchdog(4),
  );

  test(
    "a pull request that edits a changeset already on main counts only the statements it adds, so an old statement never covers a new drop",
    async () => {
      const oldChangeset =
        "---\n---\n\nTests removed: tests/shrunk.test.ts 2: an earlier pull request moved them\n";
      const run = await pullRequest(
        onePackage,
        { ...mainFiles, ".changeset/old.md": oldChangeset },
        {
          "tests/shrunk.test.ts": testFile(["one"]),
          ".changeset/old.md": `${oldChangeset}\nA line this pull request adds.\n`,
        },
      );
      const checked = await checkTestCounts(run, {
        MAIN_TEST_RESULTS: run.mainResults,
      });
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toContain(
        "ran 3: 2 removed test(s) are not stated (0 stated).",
      );
    },
    processWatchdog(4),
  );

  test(
    "editing an old statement's reason or renaming its changeset adds no stated removal, and deleting an old changeset takes none away from an unchanged file",
    async () => {
      const oldChangeset =
        "---\n---\n\nTests removed: tests/shrunk.test.ts 2: an earlier pull request moved them\n";
      const main = { ...mainFiles, ".changeset/old.md": oldChangeset };
      const drop = { "tests/shrunk.test.ts": testFile(["one"]) };
      const edited = await pullRequest(onePackage, main, {
        ...drop,
        ".changeset/old.md": oldChangeset.replace("moved them", "moved both"),
      });
      const renamed = await pullRequest(onePackage, main, {
        ...drop,
        ".changeset/old.md": null,
        ".changeset/renamed.md": oldChangeset,
      });
      const deleted = await pullRequest(onePackage, main, {
        "tests/shrunk.test.ts": testFile(["uno", "two", "three"]),
        ".changeset/old.md": null,
      });
      const exits = [];
      for (const run of [edited, renamed, deleted])
        exits.push(
          (await checkTestCounts(run, { MAIN_TEST_RESULTS: run.mainResults }))
            .exit,
        );
      expect(exits).toEqual([1, 1, 0]);
    },
    processWatchdog(8),
  );

  test(
    "a changed test file that this branch's own reports do not count is refused as uncounted at head, never read as every test removed",
    async () => {
      const run = await pullRequest(
        workspace,
        {
          "packages/alpha/tests/alpha.test.ts": testFile(["a1", "a2"]),
          "packages/beta/tests/beta.test.ts": testFile(["b1", "b2"]),
        },
        { "packages/alpha/tests/alpha.test.ts": testFile(["a1", "a2", "a3"]) },
        ["packages/beta"],
      );
      const checked = await checkTestCounts(run, {
        MAIN_TEST_RESULTS: run.mainResults,
      });
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toStartWith(
        "packages/alpha/tests/alpha.test.ts is a test file at this branch's head, but its own test reports hold no count for it.",
      );
      expect(checked.stderr).toContain(
        "Repair: run the tests of every package this branch changes with their JUnit reports (CI=true bun run test)",
      );
      expect(checked.stderr).not.toContain("runs 0 test(s)");
    },
    processWatchdog(6),
  );

  test(
    "main's reports missing, empty or unreadable refuse with a cause and a Repair, never reading as zero",
    async () => {
      const run = await pullRequest(onePackage, mainFiles, {
        "tests/kept.test.ts": testFile(["one", "two", "three"]),
      });
      const empty = folder("test-counts-empty-");
      const unreadable = folder("test-counts-unreadable-");
      write(unreadable, "junit.xml", "<testsuites>");
      const cases = [
        { env: {}, cause: "MAIN_TEST_RESULTS names no folder" },
        { env: { MAIN_TEST_RESULTS: empty }, cause: "holds no junit.xml" },
        {
          env: { MAIN_TEST_RESULTS: unreadable },
          cause: "is not a Bun JUnit report",
        },
        {
          env: { MAIN_TEST_RESULTS: join(empty, "absent") },
          cause: "cannot be read",
        },
      ];
      for (const { env, cause } of cases) {
        const checked = await checkTestCounts(run, env);
        expect([cause, checked.exit]).toEqual([cause, 1]);
        expect(checked.stderr).toContain(`Main's test reports for ${run.base}`);
        expect(checked.stderr).toContain(cause);
        expect(checked.stderr).toContain(
          "Repair: rerun the Hosted check on main",
        );
      }
      rmSync(join(run.repo, ".test-results"), { recursive: true });
      const unrun = await checkTestCounts(run, {
        MAIN_TEST_RESULTS: run.mainResults,
      });
      expect(unrun.exit).toBe(1);
      expect(unrun.stderr).toContain("its own test reports are missing");
    },
    processWatchdog(8),
  );
});

describe("the test count gate when main's counts come from an earlier main commit", () => {
  async function brokenMain() {
    const repo = folder("test-counts-earlier-");
    initRepository(repo);
    const { sha: earlier } = commitIn(repo, "chore: main with reports", {
      ...Object.fromEntries(
        Object.entries(shipped).map(([to, from]) => [
          to,
          readFileSync(join(ROOT, from), "utf8"),
        ]),
      ),
      ".gitignore": ".test-results/\n",
      "tests/touched.test.ts": testFile(["one", "two"]),
      "tests/steady.test.ts": testFile(["one", "two", "three"]),
      "tests/moved.test.ts": testFile(["one", "two", "three"]),
    });
    const earlierResults = folder("test-counts-earlier-main-");
    await testReports(repo, earlierResults, [""]);
    const { sha: base } = commitIn(repo, "feat: main that failed early", {
      "tests/touched.test.ts": testFile(["one", "two", "three", "four"]),
      "tests/added.test.ts": testFile(["one", "two"]),
      "tests/moved.test.ts": null,
      "tests/renamed.test.ts": testFile(["one", "two", "three"]),
    });
    const baseResults = folder("test-counts-base-main-");
    await testReports(repo, baseResults, [""]);
    commitIn(repo, "fix: repair main", {
      "tests/touched.test.ts": testFile(["one", "two", "three"]),
      "tests/added.test.ts": testFile(["one"]),
      "tests/steady.test.ts": testFile(["one", "two"]),
      "tests/moved.test.ts": testFile(["one"]),
    });
    await testReports(repo, repo, [""]);
    return { repo, base, earlier, earlierResults, baseResults };
  }

  test(
    "a test file main changed after the earlier commit is skipped and named, while a file main left alone is still compared against the earlier counts",
    async () => {
      const run = await brokenMain();
      const checked = await countRun(run, {
        MAIN_TEST_RESULTS: run.earlierResults,
        MAIN_COUNTS_COMMIT: run.earlier,
      });
      expect(checked.stdout.split("\n").filter(Boolean)).toEqual(
        [
          "tests/added.test.ts",
          "tests/moved.test.ts",
          "tests/touched.test.ts",
        ].map(
          (path) =>
            `${path} is not compared: main had no green run with test reports at ${run.base}, so its counts come from ${run.earlier}, and main changed this file after that commit.`,
        ),
      );
      expect(checked.exit).toBe(1);
      expect(checked.stderr).toContain(
        `tests/steady.test.ts runs 2 test(s) where main ${run.earlier.slice(0, 12)} ran 3`,
      );
      expect(checked.stderr).not.toContain("tests/touched.test.ts");
      expect(checked.stderr).not.toContain("tests/added.test.ts");
      expect(checked.stderr).not.toContain("tests/moved.test.ts");
    },
    processWatchdog(8),
  );

  test(
    "with main's own reports for the base, nothing is skipped and every changed test file is compared",
    async () => {
      const run = await brokenMain();
      const checked = await countRun(run, {
        MAIN_TEST_RESULTS: run.baseResults,
      });
      expect(checked.stdout).toBe("");
      expect(checked.exit).toBe(1);
      for (const path of [
        "tests/touched.test.ts",
        "tests/added.test.ts",
        "tests/steady.test.ts",
      ])
        expect(checked.stderr).toContain(`${path} runs `);
    },
    processWatchdog(8),
  );
});
