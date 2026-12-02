import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  checkCommitsFixture,
  markers,
} from "../../support/check-commits-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const { repositoryAt, checkCommits } = checkCommitsFixture();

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
      commit("add a lint error", { "lint-error": "" });
      const red = await checkCommits(root, [base.sha], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      const refusal = resultOf(red.stdout);
      expect(red.exit).toBe(3);
      expect(refusal.message.length).toBeLessThanOrEqual(1_900);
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
    "a base git cannot resolve is refused as a git failure with its repair",
    async () => {
      const { root, base } = repositoryAt();
      const failed = await checkCommits(root, ["no-such-revision"], {
        CHECK_COMMITS_SINCE: base.sha,
      });
      const refusal = resultOf(failed.stdout);
      expect(failed.exit).toBe(3);
      expect(refusal.causeCode).toBe("DOMAIN_COMMITS_GIT_FAILED");
      expect(refusal.message).toContain("Repair: fetch the base");
    },
    processWatchdog(1),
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
});
