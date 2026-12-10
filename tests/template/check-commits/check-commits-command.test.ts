import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkCommitsFixture,
  markers,
} from "../../support/check-commits-fixture.ts";
import { git } from "../../support/git-fixture.ts";
import {
  recordedGitEnvironment,
  hardenedGitEnvironment,
} from "../../support/recorded-git-environment-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const { folder, repositoryAt, checkCommits } = checkCommitsFixture();

function resultOf(stdout: string) {
  const envelope: unknown = JSON.parse(stdout);
  const result: unknown = Reflect.get(Object(envelope), "result");
  const repairAction: unknown = Reflect.get(Object(result), "repairAction");
  const data: unknown = Reflect.get(Object(result), "data");
  return {
    message: String(Reflect.get(Object(envelope), "message")),
    causeCode: String(Reflect.get(Object(result), "causeCode")),
    repairAction,
    data,
  };
}

describe("commits check as a front-door command", () => {
  test(
    "a green range succeeds with its transcript as data, and a red one is refused with the repair as the last line",
    async () => {
      const { root, base, commit } = repositoryAt();
      commit("a green commit", { "a.txt": "a" });
      const green = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      expect(green.exit).toBe(0);
      expect(resultOf(green.stdout)).toMatchObject({
        causeCode: "SUCCESS_UNCHANGED",
        data: { base: base.sha },
      });
      commit("add a lint error", { "lint-error": "" });
      const red = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      const refusal = resultOf(red.stdout);
      expect(red.exit).toBe(3);
      expect(refusal.causeCode).toBe("DOMAIN_COMMITS_RED");
      expect(refusal.message).toMatch(
        /\nRepair: change each red commit itself/,
      );
      expect(refusal.message.match(/^Repair:/gm)).toHaveLength(1);
      expect(String(refusal.repairAction)).toStartWith("Repair: ");
    },
    processWatchdog(2),
  );

  test(
    "a red commit with a huge log keeps the message under 1,900 characters and the transcript under 64 KiB, and the message still ends with the repair",
    async () => {
      const { root, base, commit } = repositoryAt({
        scripts: {
          ...markers,
          lint: "test ! -e lint-error || { head -c 200000 /dev/zero | tr '\\0' x; exit 1; }",
        },
      });
      const failing = commit("add a lint error", { "lint-error": "" });
      const red = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      const refusal = resultOf(red.stdout);
      expect(red.exit).toBe(3);
      expect(refusal.message.length).toBeLessThanOrEqual(1_900);
      const transcript = String(
        Reflect.get(Object(refusal.data), "transcript"),
      );
      for (const kept of [refusal.message, transcript])
        for (const line of [
          `RED ${failing.short} add a lint error`,
          "Failed: bun run lint",
          `Rerun locally: CHECK_COMMITS_SINCE='${base.sha}'`,
        ])
          expect(kept).toContain(line);
      expect(refusal.message).toMatch(
        /\nRepair: change each red commit itself.*$/,
      );
      expect(
        String(Reflect.get(Object(refusal.data), "transcript")).length,
      ).toBeLessThanOrEqual(65_536);
    },
    processWatchdog(2),
  );

  test(
    "a range with no commit is refused with a repair that names the base",
    async () => {
      const { root, base } = repositoryAt();
      const none = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      const refusal = resultOf(none.stdout);
      expect(none.exit).toBe(3);
      expect(refusal.causeCode).toBe("DOMAIN_COMMITS_NONE");
      expect(refusal.message).toContain("Repair: name a base that");
    },
    processWatchdog(1),
  );

  test(
    "a base or head git cannot resolve is refused naming that revision, with a repair that corrects or fetches it",
    async () => {
      const { root, base, commit } = repositoryAt();
      commit("a green commit", { "a.txt": "a" });
      for (const [args, named] of [
        [["no-such-revision"], "base revision no-such-revision"],
        [[base.sha, "no-such-head"], "head revision no-such-head"],
      ] as const) {
        const failed = await checkCommits(root, [...args], {
          CHECK_COMMITS_SINCE: base.sha,
        });
        const refusal = resultOf(failed.stdout);
        expect(failed.exit).toBe(3);
        expect(refusal.causeCode).toBe("DOMAIN_COMMITS_REVISION_MISSING");
        expect(refusal.message).toContain(named);
        expect(refusal.message).toContain(
          "Repair: correct the base or head revision the message names, or fetch it",
        );
      }
    },
    processWatchdog(2),
  );

  test(
    "a worktree git cannot add is refused as a git failure with its repair",
    async () => {
      const { root, base, commit } = repositoryAt();
      commit("a green commit", { "a.txt": "a" });
      const bin = folder("check-commits-bin-");
      const stub = join(bin, "git");
      writeFileSync(
        stub,
        `#!/bin/sh\nif [ "$1 $2 $3 $4" = "-c core.hooksPath=/dev/null worktree add" ]; then echo 'fatal: stubbed' >&2; exit 128; fi\nexec '${Bun.which("git")}' "$@"\n`,
        { mode: 0o755 },
      );
      const failed = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      });
      const refusal = resultOf(failed.stdout);
      expect(failed.exit).toBe(3);
      expect(refusal.causeCode).toBe("DOMAIN_COMMITS_GIT_FAILED");
      expect(refusal.message).toContain("Repair: fetch the base");
    },
    processWatchdog(2),
  );

  test("a stop signal is declared as it behaves: SIGHUP is a refusal, SIGINT and SIGTERM end the process with their exit codes", () => {
    const help = Bun.spawnSync(
      [process.execPath, "src/cli.ts", "commits", "check", "--help"],
      { cwd: join(import.meta.dir, "../../..") },
    ).stdout.toString();
    expect(help).toContain("exit 130 and 143 and print no result");
    expect(help).toContain(
      "DOMAIN_COMMITS_STOPPED  The run received SIGHUP before",
    );
  });

  test(
    "the git calls the range makes run with locks, lazy fetch, prompts and replaced objects off, whatever the caller exports",
    async () => {
      const { root, base, commit } = repositoryAt();
      commit("a green commit", { "a.txt": "a" });
      const recorded = recordedGitEnvironment(folder("check-commits-git-env-"));
      await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
        PATH: recorded.path,
        GIT_OPTIONAL_LOCKS: "1",
        GIT_NO_LAZY_FETCH: "0",
        GIT_TERMINAL_PROMPT: "1",
        GIT_NO_REPLACE_OBJECTS: "0",
      });
      // Platform: the doctor preflight reads the push remote through its own git helper.
      const calls = recorded
        .calls()
        .filter((call) => !call.includes("remote get-url"));
      expect(calls.length).toBeGreaterThan(0);
      expect(
        calls.filter((call) => !call.startsWith(`${hardenedGitEnvironment} `)),
      ).toEqual([]);
    },
    processWatchdog(2),
  );

  test(
    "a git location the caller exports does not point the range at another repository",
    async () => {
      const { root, base, commit } = repositoryAt();
      commit("a green commit", { "a.txt": "a" });
      const { root: other } = repositoryAt();
      const hook = {
        GIT_DIR: join(other, ".git"),
        GIT_WORK_TREE: other,
        GIT_INDEX_FILE: join(other, ".git", "index"),
      };
      const checked = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
        ...hook,
      });
      expect(checked.exit).toBe(0);
      expect(resultOf(checked.stdout)).toMatchObject({
        causeCode: "SUCCESS_UNCHANGED",
        data: { base: base.sha },
      });
    },
    processWatchdog(2),
  );

  test(
    "an em dash or en dash in a commit subject is refused with the dash repair",
    async () => {
      for (const [label, dash] of [
        ["em dash", "\u2014"],
        ["en dash", "\u2013"],
      ] as const) {
        const { root, base, commit } = repositoryAt();
        const red = commit(`feat: add ${label} ${dash} check`, {
          "a.txt": "a",
        });
        const checked = await checkCommits(root, [base.sha], {
          CHECK_COMMITS_SINCE: base.sha,
        });
        const refusal = resultOf(checked.stdout);
        expect(checked.exit).toBe(3);
        expect(refusal.causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");
        expect(refusal.message).toContain(`RED ${red.short} `);
        expect(refusal.message).toContain("Failed: commit message");
        expect(refusal.message).toContain(
          "Repair: replace the dash with a full stop, comma, colon or `to`",
        );
        expect(refusal.message.match(/^Repair:/gm)).toHaveLength(1);
        expect(refusal.message).not.toContain("change each red commit itself");
        expect(refusal.repairAction).toBe(
          "Repair: replace the dash with a full stop, comma, colon or `to`, then run commits check again.",
        );
      }
    },
    processWatchdog(2),
  );

  test(
    "an em dash or en dash in a commit body is refused with the dash repair",
    async () => {
      for (const [label, dash] of [
        ["em dash", "\u2014"],
        ["en dash", "\u2013"],
      ] as const) {
        const { root, base, commit } = repositoryAt();
        const red = commit(
          `feat: clean subject for ${label}`,
          { "a.txt": "a" },
          `Body explains the rule ${dash} outside backticks.`,
        );
        const checked = await checkCommits(root, [base.sha], {
          CHECK_COMMITS_SINCE: base.sha,
        });
        const refusal = resultOf(checked.stdout);
        expect(checked.exit).toBe(3);
        expect(refusal.causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");
        expect(refusal.message).toContain(`RED ${red.short} `);
        expect(refusal.message).toContain("Failed: commit message");
        expect(refusal.message).toContain(
          "Repair: replace the dash with a full stop, comma, colon or `to`",
        );
        expect(refusal.message.match(/^Repair:/gm)).toHaveLength(1);
        expect(refusal.message).not.toContain("change each red commit itself");
        expect(refusal.repairAction).toBe(
          "Repair: replace the dash with a full stop, comma, colon or `to`, then run commits check again.",
        );
      }
    },
    processWatchdog(2),
  );

  test(
    "an em dash or en dash inside backticks in subject or body passes",
    async () => {
      const { root, base, commit } = repositoryAt();
      commit(
        "feat: allow `\u2014` and `\u2013` in backticks",
        { "a.txt": "a" },
        "Inline `\u2014` and `\u2013` pass.\n\n```\nconst a = '\u2014';\nconst b = '\u2013';\n```",
      );
      const checked = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      expect(checked.exit).toBe(0);
      expect(resultOf(checked.stdout)).toMatchObject({
        causeCode: "SUCCESS_UNCHANGED",
        data: { base: base.sha },
      });
    },
    processWatchdog(2),
  );

  test(
    "a commit message git show cannot read or that is killed by SIGKILL is refused as a git failure before any worktree runs",
    async () => {
      const cases = [
        {
          script: `if [ "$1" = "show" ]; then echo 'fatal: stubbed show' >&2; exit 128; fi`,
          expected: "fatal: stubbed show",
        },
        {
          script: `if [ "$1" = "show" ]; then kill -KILL $$; fi`,
          expected: "git show was killed by SIGKILL",
        },
      ] as const;
      for (const { script, expected } of cases) {
        const { root, base, commit } = repositoryAt();
        commit("a green commit", { "a.txt": "a" });
        const bin = folder("check-commits-show-bin-");
        writeFileSync(
          join(bin, "git"),
          `#!/bin/sh\n${script}\nexec '${Bun.which("git")}' "$@"\n`,
          { mode: 0o755 },
        );
        const failed = await checkCommits(root, [base.sha], {
          CHECK_COMMITS_SINCE: base.sha,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
        });
        const refusal = resultOf(failed.stdout);
        expect(failed.exit).toBe(3);
        expect(refusal.causeCode).toBe("DOMAIN_COMMITS_GIT_FAILED");
        expect(refusal.message).toContain(expected);
        expect(refusal.message).toContain("Repair: fetch the base");
      }
    },
    processWatchdog(2),
  );

  test(
    "a commit message with an em dash is still refused when i18n.logOutputEncoding is CP1252",
    async () => {
      const { root, base, commit } = repositoryAt();
      git(root, "config", "i18n.logOutputEncoding", "CP1252");
      commit("feat: cp1252 \u2014 dash", { "a.txt": "a" });
      const checked = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      const refusal = resultOf(checked.stdout);
      expect(checked.exit).toBe(3);
      expect(refusal.causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");
      expect(refusal.message).toContain("Failed: commit message");
    },
    processWatchdog(2),
  );
});
