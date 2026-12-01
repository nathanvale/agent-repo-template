import { expect, test } from "bun:test";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import {
  installedKernelCommit,
  pinMoveRepositoryFixture,
} from "../../support/pin-move-repository-fixture.ts";

const fixture = pinMoveRepositoryFixture();
const pointer = ".agents/skills/agent-cli-kernel/SKILL.md";

test.each([
  [pointer, ["assume-unchanged"], "h"],
  ["package.json", ["skip-worktree"], "S"],
  ["bun.lock", ["skip-worktree"], "S"],
  [pointer, ["assume-unchanged", "skip-worktree"], "s"],
] as const)(
  "refuses index flags on %s (%j) before writing or installing",
  async (path, flags, tag) => {
    const repo = await fixture.installedRepository("pin-move-index-flags-");
    commitIn(repo, "track starting kernel lockfile", {
      "bun.lock": readFileSync(join(repo, "bun.lock"), "utf8"),
    });
    const head = git(repo, "rev-parse", "HEAD");
    const branches = gitOutput(repo, "for-each-ref", "refs/heads");
    const installed = installedKernelCommit(repo);
    for (const flag of flags) git(repo, "update-index", `--${flag}`, path);
    appendFileSync(
      join(repo, path),
      path === "package.json" ? "\n \n" : "\nlocal edit\n",
    );
    const before = ["package.json", "bun.lock", pointer].map((file) =>
      readFileSync(join(repo, file), "utf8"),
    );
    expect(gitOutput(repo, "ls-files", "-v", "--", path)).toBe(
      `${tag} ${path}\n`,
    );
    expect(gitOutput(repo, "status", "--porcelain")).toBe("");

    for (const json of [false, true]) {
      const run = await fixture.runPinMove([
        fixture.targetCommit,
        "--kernel",
        fixture.kernelRepo,
        "--repository",
        repo,
        ...(json ? ["--json"] : []),
      ]);
      expect({ exit: run.exit, stderr: run.stderr }).toMatchObject({ exit: 3 });
      let message: string;
      if (json) {
        expect(run.stderr).toBe("");
        const envelope = JSON.parse(run.stdout) as {
          message: string;
          result: {
            causeCode: string;
            outcome: string;
            transactionState: string;
          };
        };
        expect(envelope.result).toMatchObject({
          causeCode: "DOMAIN_PIN_REPOSITORY_INDEX_FLAGS",
          outcome: "refused",
          transactionState: "unchanged",
        });
        message = envelope.message;
      } else {
        expect(run.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
        expect(run.stderr).toContain("[DOMAIN_PIN_REPOSITORY_INDEX_FLAGS]");
        message = run.stderr;
      }
      expect(message).toContain(path);
      for (const flag of flags) {
        expect(message).toContain(flag);
        expect(message).toContain(`git update-index --no-${flag} ${path}`);
      }
      expect(message).toContain("keep or commit the local edit");
      expect(message).toContain("bun run pin:move again");
      expect(git(repo, "rev-parse", "HEAD")).toBe(head);
      expect(gitOutput(repo, "for-each-ref", "refs/heads")).toBe(branches);
      expect(git(repo, "branch", "--show-current")).toBe("main");
      expect(installedKernelCommit(repo)).toBe(installed);
      expect(
        ["package.json", "bun.lock", pointer].map((file) =>
          readFileSync(join(repo, file), "utf8"),
        ),
      ).toEqual(before);
    }
  },
  180_000,
);

test("moves the Pin when skip-worktree is set only on an unrelated file", async () => {
  const repo = fixture.freshRepository("pin-move-unrelated-index-flag-");
  git(repo, "update-index", "--skip-worktree", ".gitignore");
  appendFileSync(join(repo, ".gitignore"), "\nlocal-only\n");
  const before = readFileSync(join(repo, ".gitignore"), "utf8");
  expect(gitOutput(repo, "ls-files", "-v", "--", ".gitignore")).toBe(
    "S .gitignore\n",
  );
  expect(gitOutput(repo, "status", "--porcelain")).toBe("");
  const run = await fixture.runPinMove([
    fixture.targetCommit,
    "--kernel",
    fixture.kernelRepo,
    "--repository",
    repo,
  ]);
  expect({ exit: run.exit, stderr: run.stderr }).toEqual({
    exit: 0,
    stderr: "",
  });
  expect(run.stdout).toContain("Moved kernel Pin");
  expect(git(repo, "branch", "--show-current")).toBe(
    `pin-move/${fixture.targetCommit.slice(0, 7)}`,
  );
  expect(fixture.targetCommit).toStartWith(installedKernelCommit(repo));
  expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe(before);
}, 180_000);
