import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  invoke,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";
import {
  addScript,
  commitEverything,
  dryRun,
  summarizedRun,
  templateCopy,
  turbo,
} from "../../support/turbo-fixture.ts";

const hashLine =
  /^(\w+): cache (?:miss|hit), (?:executing|replaying logs \(no errors\)) ([0-9a-f]{16})(?: \(only logging errors\))?$/gm;

async function install(root: string): Promise<void> {
  requireSuccess(
    await runIn(root, ["install", "--frozen-lockfile"], {}),
    "install frozen lockfile",
  );
}

describe("a bootstrapped repository", () => {
  let folder: string;
  let first: string;
  let second: string;
  beforeAll(async () => {
    folder = testFolder("turbo-flags-");
    first = join(folder, "repository");
    requireSuccess(
      await invoke(
        "--destination",
        first,
        "--source-packet",
        "https://example.test/source",
        "--json",
      ),
      "bootstrap",
    );
    await install(first);
    git(first, "init", "--quiet", "--initial-branch=main");
    git(first, "config", "core.hooksPath", "/dev/null");
    commitEverything(first, "base");
    second = join(folder, "second-worktree");
    git(first, "worktree", "add", "--quiet", "--detach", second, "HEAD");
    await install(second);
  }, processWatchdog(4));
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  test(
    "replays every Turborepo task from a second worktree, and an errors-only run prints one hash line per passing task",
    () => {
      const cold = turbo(first, [
        "run",
        "build",
        "test",
        "--output-logs=errors-only",
      ]);
      expect(cold.exitCode).toBe(0);
      const lines = [...cold.stdout.matchAll(hashLine)];
      expect(lines.map(([, task]) => task)).toEqual(["build", "test"]);
      expect(cold.stdout).toContain("(only logging errors)");
      const replay = summarizedRun(second, ["build", "test"]);
      expect(
        [...replay.tasks.values()].map(({ taskId, cacheStatus, hash }) => [
          taskId,
          cacheStatus,
          hash,
        ]),
      ).toEqual(lines.map(([, task = "", hash = ""]) => [task, "HIT", hash]));
    },
    processWatchdog(4),
  );

  test("selects no build task for a git range that changed only a file under tests/, and still selects test", () => {
    appendFileSync(join(first, "tests/cli.test.ts"), "\n");
    const changed = commitEverything(first, "change only a test file");
    const range = `[${changed}^1]`;
    expect([...dryRun(first, ["build", `--filter=${range}`]).keys()]).toEqual(
      [],
    );
    expect([...dryRun(first, ["test", `--filter=${range}`]).keys()]).toContain(
      "test",
    );
  });
});

describe("the template, which has no build script", () => {
  test("starts no build task when asked for build and test", () => {
    const copy = templateCopy("turbo-no-build-");
    try {
      addScript(copy.root, "test", "true");
      const { tasks } = summarizedRun(copy.root, ["build", "test"]);
      expect([...tasks.keys()]).toEqual(["test"]);
    } finally {
      rmSync(copy.folder, { recursive: true, force: true });
    }
  });
});
