import { describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { CheckResult } from "../../../src/doctor/doctor.ts";
import { readyProject, runDoctor } from "../../support/doctor-push-fixture.ts";
import { ownedFolders, writeExecutable } from "../../support/fixture-files.ts";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";
import { whileGitHangs, withToolsFirst } from "../../support/hung-git.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();

function mainResult(results: readonly CheckResult[]): CheckResult {
  const found = results.find((result) => result.check === "main");
  if (found === undefined) throw new Error("doctor report has no main check.");
  return found;
}

function behindProject(): { root: string; older: string; newer: string } {
  const root = readyProject(folder);
  initRepository(root);
  git(root, "remote", "add", "origin", join(root, "no-such-origin.git"));
  const older = commitIn(root, "chore: first", {}).sha;
  const newer = commitIn(root, "chore: second", {}).sha;
  git(root, "update-ref", "refs/remotes/origin/main", newer);
  git(root, "reset", "--quiet", "--soft", older);
  return { root, older, newer };
}

function runRepair(detail: string): void {
  const repair = /Repair: (.+)$/.exec(detail)?.[1];
  if (repair === undefined) throw new Error(`no Repair in: ${detail}`);
  const ran = Bun.spawnSync(["sh", "-c", repair], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 4_000,
  });
  expect(ran.exitCode, ran.stderr.toString()).toBe(0);
}

describe("doctor main check", () => {
  test(
    "warns when local main is behind origin/main, reading local refs only, and its repair fast-forwards the checkout",
    async () => {
      const { root, newer } = behindProject();

      const result = mainResult((await runDoctor(root)).results);

      expect(result).toEqual({
        status: "WARN",
        check: "main",
        detail: `local main is 1 commit behind origin/main as last fetched. Repair: git -C ${realpathSync(root)} merge --ff-only origin/main`,
      });
      runRepair(result.detail);
      expect(git(root, "rev-parse", "refs/heads/main")).toBe(newer);
      expect(mainResult((await runDoctor(root)).results).status).toBe("ok");
    },
    processWatchdog(2),
  );

  test(
    "names a fetch from the local repository when no checkout has main, and that repair moves main",
    async () => {
      const { root, newer } = behindProject();
      git(root, "switch", "--quiet", "--create", "feature");

      const result = mainResult((await runDoctor(root)).results);

      expect(result).toEqual({
        status: "WARN",
        check: "main",
        detail: `local main is 1 commit behind origin/main as last fetched. Repair: git -C ${root} fetch . origin/main:main`,
      });
      runRepair(result.detail);
      expect(git(root, "rev-parse", "refs/heads/main")).toBe(newer);
    },
    processWatchdog(2),
  );

  test(
    "is ok when main matches origin/main or is only ahead of it",
    async () => {
      const { root, older, newer } = behindProject();
      git(root, "reset", "--quiet", "--soft", newer);
      const level = mainResult((await runDoctor(root)).results);
      git(root, "update-ref", "refs/remotes/origin/main", older);
      const ahead = mainResult((await runDoctor(root)).results);

      expect([level, ahead]).toEqual([
        {
          status: "ok",
          check: "main",
          detail: "local main is not behind origin/main as last fetched.",
        },
        {
          status: "ok",
          check: "main",
          detail: "local main is not behind origin/main as last fetched.",
        },
      ]);
    },
    processWatchdog(2),
  );

  test(
    "is ok when there is no origin/main to compare",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      commitIn(root, "chore: first", {});

      expect(mainResult((await runDoctor(root)).results)).toEqual({
        status: "ok",
        check: "main",
        detail: "no local main and origin/main pair to compare.",
      });
    },
    processWatchdog(1),
  );

  test(
    "warns with the commits to move when main has diverged from origin/main",
    async () => {
      const { root } = behindProject();
      commitIn(root, "chore: local only", {});

      expect(mainResult((await runDoctor(root)).results)).toEqual({
        status: "WARN",
        check: "main",
        detail: `local main is 1 commit behind origin/main as last fetched and has 1 commit origin/main lacks, so it cannot fast-forward. Repair: git -C ${root} log --oneline origin/main..main lists them; move them to another branch, then run bun run doctor again.`,
      });
    },
    processWatchdog(1),
  );

  test(
    "warns with a repair when git cannot read the refs",
    async () => {
      const root = readyProject(folder);
      const tools = folder("doctor-main-git-");
      writeExecutable(tools, "git", 'echo "fatal: broken refs" >&2\nexit 2');

      const result = await withToolsFirst(tools, () => runDoctor(root));

      expect(mainResult(result.results)).toEqual({
        status: "WARN",
        check: "main",
        detail: `git for-each-ref refs/heads/main refs/remotes/origin/main exited 2 (fatal: broken refs). Repair: run git -C ${root} for-each-ref refs/heads/main refs/remotes/origin/main to see why.`,
      });
    },
    processWatchdog(1),
  );

  test(
    "warns with an install repair when git cannot start",
    async () => {
      const root = readyProject(folder);

      const result = mainResult(
        (await runDoctor(root, { PATH: folder("doctor-main-empty-path-") }))
          .results,
      );

      expect(result.status).toBe("WARN");
      expect(result.detail).toStartWith("git could not start (");
      expect(result.detail).toEndWith(
        "). Repair: install git or add it to PATH.",
      );
    },
    processWatchdog(1),
  );

  test(
    "warns with a rerun repair when git hangs",
    async () => {
      const root = readyProject(folder);

      const report = await whileGitHangs(folder("doctor-main-hung-git-"), () =>
        runDoctor(root),
      );

      expect(mainResult(report.results)).toEqual({
        status: "WARN",
        check: "main",
        detail: `git for-each-ref refs/heads/main refs/remotes/origin/main timed out. Repair: run git -C ${root} for-each-ref refs/heads/main refs/remotes/origin/main to see why it hung.`,
      });
    },
    processWatchdog(1),
  );

  test(
    "warns with a rerun repair when git prints invalid UTF-8",
    async () => {
      const root = readyProject(folder);
      const tools = folder("doctor-main-invalid-utf8-git-");
      writeExecutable(
        tools,
        "git",
        "case \"$*\" in *for-each-ref*) printf '\\377\\376\\n' ;; esac",
      );

      const result = await withToolsFirst(tools, () => runDoctor(root));

      expect(mainResult(result.results)).toEqual({
        status: "WARN",
        check: "main",
        detail: `git for-each-ref refs/heads/main refs/remotes/origin/main output is not valid UTF-8 text. Repair: run git -C ${root} for-each-ref refs/heads/main refs/remotes/origin/main to see why.`,
      });
    },
    processWatchdog(1),
  );

  test(
    "warns with a rerun repair when git prints counts it cannot parse",
    async () => {
      const root = readyProject(folder);
      const tools = folder("doctor-main-bad-counts-git-");
      writeExecutable(
        tools,
        "git",
        [
          'case "$*" in',
          "  *for-each-ref*) printf 'a commit\\trefs/heads/main\\nb commit\\trefs/remotes/origin/main\\n' ;;",
          "  *rev-list*) echo many ;;",
          "esac",
        ].join("\n"),
      );

      const result = await withToolsFirst(tools, () => runDoctor(root));

      expect(mainResult(result.results)).toEqual({
        status: "WARN",
        check: "main",
        detail: `git rev-list --left-right --count refs/heads/main...refs/remotes/origin/main printed "many\\n", not two counts. Repair: run git -C ${root} rev-list --left-right --count refs/heads/main...refs/remotes/origin/main to see why.`,
      });
    },
    processWatchdog(1),
  );

  test(
    "is ok outside a git repository",
    async () => {
      const root = readyProject(folder);

      const result = mainResult(
        (
          await runDoctor(root, {
            GIT_CEILING_DIRECTORIES: join(root, ".."),
          })
        ).results,
      );

      expect(result).toEqual({
        status: "ok",
        check: "main",
        detail: "no local main and origin/main pair to compare.",
      });
    },
    processWatchdog(1),
  );
});
