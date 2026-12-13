import { describe, expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { check } from "../../../src/commits/check.ts";
import {
  captured,
  createCommitCheckFixture,
  ledgered,
  ledgerScript,
  refusal,
} from "../../support/check-commits-in-process-fixture.ts";
import { worktreeLines } from "../../support/git-fixture.ts";
import { whileGitHangs } from "../../support/hung-git.ts";
import { processWatchdog } from "../../support/process.ts";

const { folder, repositoryAt, inTemporaryFolder, worktreeAt } =
  createCommitCheckFixture();

const lockfileListingADroppedDependency = JSON.stringify({
  lockfileVersion: 1,
  workspaces: { "": { dependencies: { dep: "file:./dep" } } },
  packages: { dep: ["dep@file:dep", {}] },
});

function registrations(root: string): string[] {
  const folder = join(root, ".git", "worktrees");
  return existsSync(folder) ? readdirSync(folder) : [];
}

describe("the worktree release after a check", () => {
  test(
    "a registered worktree is removed with its administrative folder",
    async () => {
      const { root, commit, run } = repositoryAt();
      const plain = commit("a plain commit", { "a.txt": "a" });

      const shown = await inTemporaryFolder(async (temporary) => {
        const result = await captured(() => check(run, plain));
        expect(readdirSync(temporary)).toEqual([]);
        return result;
      });

      expect(shown.value).toEqual({ ...plain, result: { status: "green" } });
      expect(shown.stderr).toBe("");
      expect(worktreeLines(root)).toEqual([`worktree ${realpathSync(root)}`]);
      expect(registrations(root)).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "a worktree git refuses to remove keeps a registration that names another folder, and says how to repair it",
    async () => {
      const { root, commit, run } = repositoryAt({
        scripts: {
          typecheck:
            'git worktree lock "$PWD" && echo "$PWD/elsewhere/.git" > "$(git rev-parse --git-dir)/gitdir"',
          lint: "true",
        },
      });
      const moved = commit("repoint the registration", { "a.txt": "a" });

      const { shown, temporary } = await inTemporaryFolder(
        async (temporary) => {
          const result = await captured(() => check(run, moved));
          expect(readdirSync(temporary)).toEqual([]);
          return { shown: result, temporary };
        },
      );

      const [name = ""] = registrations(root);
      const dir = join(realpathSync(temporary), name);
      const admin = join(realpathSync(root), ".git", "worktrees", name);
      expect(registrations(root)).toEqual([name]);
      expect(name.startsWith("check-commits-")).toBe(true);
      expect(shown.stderr).toBe(
        `git worktree remove failed for ${dir}, and ${admin} no longer names it, so that registration stays. Repair: git worktree prune\n`,
      );
    },
    processWatchdog(1),
  );

  test(
    "a worktree git refuses to remove leaves another worktree's stale registration, which git worktree prune would delete",
    async () => {
      const { root, commit, run } = repositoryAt({
        scripts: { typecheck: 'git worktree lock "$PWD"', lint: "true" },
      });
      const stale = worktreeAt(root, "stale");
      rmSync(stale.dir, { recursive: true, force: true });
      const locked = commit("lock the worktree from a step", { "a.txt": "a" });

      await inTemporaryFolder(() => captured(() => check(run, locked)));

      expect(registrations(root)).toEqual([basename(stale.admin)]);
      expect(existsSync(stale.admin)).toBe(true);
    },
    processWatchdog(1),
  );

  test(
    "a locked worktree whose administrative folder lost its gitdir file keeps that folder",
    async () => {
      const { root, commit, run } = repositoryAt({
        scripts: {
          typecheck:
            'git worktree lock "$PWD" && rm "$(git rev-parse --git-dir)/gitdir"',
          lint: "true",
        },
      });
      const headless = commit("drop the gitdir file", { "a.txt": "a" });

      const shown = await inTemporaryFolder(async (temporary) => {
        const result = await captured(() => check(run, headless));
        expect(readdirSync(temporary)).toEqual([]);
        return result;
      });

      expect(registrations(root)).toHaveLength(1);
      expect(shown.stderr).toContain("no longer names it");
    },
    processWatchdog(1),
  );

  test(
    "a worktree whose administrative folder is already gone is deleted quietly",
    async () => {
      const { root, commit, run } = repositoryAt({
        scripts: {
          typecheck: 'rm -rf "$(git rev-parse --git-dir)"',
          lint: "true",
        },
      });
      const orphaned = commit("drop the administrative folder", {
        "a.txt": "a",
      });

      const shown = await inTemporaryFolder(async (temporary) => {
        const result = await captured(() => check(run, orphaned));
        expect(readdirSync(temporary)).toEqual([]);
        return result;
      });

      expect(shown.stderr).toBe("");
      expect(registrations(root)).toEqual([]);
      expect(worktreeLines(root)).toEqual([`worktree ${realpathSync(root)}`]);
    },
    processWatchdog(1),
  );
});

describe("check", () => {
  test(
    "a green commit runs typecheck then lint in a worktree under the temporary folder, is judged green, and leaves no worktree behind",
    async () => {
      const ledger = join(folder("check-commits-process-ledger-"), "steps");
      const places = `${ledger}-places`;
      const { root, commit, run } = repositoryAt({
        scripts: {
          typecheck: ledgerScript(
            ledger,
            "typecheck",
            `pwd >> '${places}'; true`,
          ),
          lint: ledgerScript(ledger, "lint", `pwd >> '${places}'; true`),
        },
      });
      const green = commit("a green commit", { "a.txt": "a" });

      const { checked, temporary } = await inTemporaryFolder(
        async (temporary) => {
          const result = await check(run, green);
          expect(readdirSync(temporary)).toEqual([]);
          return { checked: result, temporary };
        },
      );

      const [first = "", second] = readFileSync(places, "utf8")
        .split("\n")
        .filter(Boolean);
      expect(checked).toEqual({ ...green, result: { status: "green" } });
      expect(ledgered(ledger)).toEqual(["typecheck", "lint"]);
      expect(dirname(first)).toBe(realpathSync(temporary));
      expect(basename(first).startsWith("check-commits-")).toBe(true);
      expect(second).toBe(first);
      expect(worktreeLines(root)).toHaveLength(1);
    },
    processWatchdog(1),
  );

  test(
    "a failing typecheck is red at that step and lint never runs",
    async () => {
      const ledger = join(folder("check-commits-process-ledger-"), "steps");
      const { root, commit, run } = repositoryAt({
        scripts: {
          typecheck: ledgerScript(ledger, "typecheck", "test ! -e type-error"),
          lint: ledgerScript(ledger, "lint", "true"),
        },
      });
      const red = commit("add a type error", { "type-error": "" });

      const checked = await check(run, red);

      expect(checked).toMatchObject({
        ...red,
        result: { status: "red", failed: ["run", "typecheck"] },
      });
      expect(checked.result).toHaveProperty(
        "output",
        expect.stringContaining('error: script "typecheck" exited with code 1'),
      );
      expect(ledgered(ledger)).toEqual(["typecheck"]);
      expect(worktreeLines(root)).toHaveLength(1);
    },
    processWatchdog(1),
  );

  test(
    "a failing lint is red at that step after typecheck passed",
    async () => {
      const ledger = join(folder("check-commits-process-ledger-"), "steps");
      const { commit, run } = repositoryAt({
        scripts: {
          typecheck: ledgerScript(ledger, "typecheck", "true"),
          lint: ledgerScript(ledger, "lint", "test ! -e lint-error"),
        },
      });
      const red = commit("add a lint error", { "lint-error": "" });

      const checked = await check(run, red);

      expect(checked).toMatchObject({
        ...red,
        result: { status: "red", failed: ["run", "lint"] },
      });
      expect(checked.result).toHaveProperty(
        "output",
        expect.stringContaining('error: script "lint" exited with code 1'),
      );
      expect(ledgered(ledger)).toEqual(["typecheck", "lint"]);
    },
    processWatchdog(1),
  );

  test(
    "a lockfile that does not match its manifest is red at the frozen install, before any script runs",
    async () => {
      const ledger = join(folder("check-commits-process-ledger-"), "steps");
      const { commit, run } = repositoryAt({
        scripts: {
          typecheck: ledgerScript(ledger, "typecheck", "true"),
          lint: ledgerScript(ledger, "lint", "true"),
        },
      });
      const red = commit("keep a lockfile for a removed dependency", {
        "bun.lock": lockfileListingADroppedDependency,
      });

      const checked = await check(run, red);

      expect(checked).toMatchObject({
        ...red,
        result: { status: "red", failed: ["install", "--frozen-lockfile"] },
      });
      expect(checked.result).toHaveProperty(
        "output",
        expect.stringContaining(
          "error: lockfile had changes, but lockfile is frozen",
        ),
      );
      expect(ledgered(ledger)).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "a commit git cannot check out is refused with git's own message and leaves no worktree behind",
    async () => {
      const { root, run } = repositoryAt();
      const sha = "0".repeat(40);

      await inTemporaryFolder(async (temporary) => {
        const shown = await captured(() =>
          refusal(
            check(run, { sha, short: "0000000", subject: "no such commit" }),
          ),
        );
        expect(shown.value).toBe(`fatal: bad object ${sha}`);
        expect(shown.stderr).toBe("");
        expect(readdirSync(temporary)).toEqual([]);
      });

      expect(worktreeLines(root)).toHaveLength(1);
    },
    processWatchdog(1),
  );

  test(
    "a step killed by a signal gives no verdict, names the step and the commit, and leaves no worktree behind",
    async () => {
      const { root, commit, run } = repositoryAt({
        scripts: { typecheck: "kill -KILL $PPID", lint: "true" },
      });
      const killed = commit("kill the typecheck", { "a.txt": "a" });

      await inTemporaryFolder(async (temporary) => {
        expect(await refusal(check(run, killed))).toBe(
          `bun run typecheck was killed by SIGKILL while checking ${killed.short}, so it has no verdict.`,
        );
        expect(readdirSync(temporary)).toEqual([]);
      });

      expect(worktreeLines(root)).toHaveLength(1);
    },
    processWatchdog(1),
  );

  test(
    "a worktree a step locked is still released, with its administrative folder, and nothing is printed",
    async () => {
      const { root, run, commit } = repositoryAt({
        scripts: {
          typecheck: 'git worktree lock "$PWD"',
          lint: "true",
        },
      });
      const locked = commit("lock the worktree from a step", { "a.txt": "a" });

      const shown = await inTemporaryFolder(async (temporary) => {
        const result = await captured(() => check(run, locked));
        expect(readdirSync(temporary)).toEqual([]);
        return result;
      });

      expect(shown.value).toEqual({ ...locked, result: { status: "green" } });
      expect(shown.stderr).toBe("");
      expect(worktreeLines(root)).toEqual([`worktree ${realpathSync(root)}`]);
      expect(readdirSync(join(root, ".git", "worktrees"))).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "an em dash or en dash outside backticks fails at commit-message before any worktree step runs",
    async () => {
      const ledger = join(folder("check-commits-process-ledger-"), "steps");
      const { commit, run } = repositoryAt({
        scripts: {
          typecheck: ledgerScript(ledger, "typecheck", "true"),
          lint: ledgerScript(ledger, "lint", "true"),
        },
      });
      const cases = [
        commit("feat: subject \u2014 dash", { "a.txt": "a" }),
        commit("feat: subject \u2013 dash", { "b.txt": "b" }),
        commit("feat: body em dash", { "c.txt": "c" }, "Body \u2014 dash"),
        commit("feat: body en dash", { "d.txt": "d" }, "Body \u2013 dash"),
        commit("feat: `code` \u2014 prose", { "e.txt": "e" }),
        commit("feat: `unclosed \u2014 dash", { "f.txt": "f" }),
      ];

      for (const red of cases) {
        const checked = await check(run, red);
        expect(checked).toMatchObject({
          ...red,
          result: { status: "red", failed: "commit-message" },
        });
      }
      expect(ledgered(ledger)).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "dashes inside single backticks, double backticks, fenced code blocks and plain ASCII hyphens pass",
    async () => {
      const { commit, run } = repositoryAt();
      const green = commit(
        "feat: allow `\u2014` and ``a ` \u2013 b`` and --flag",
        { "a.txt": "a" },
        "Plain - hyphen and -- double.\n\nInline `\u2014` and ``\u2013``.\n\n```ts\nconst x = '\u2014';\n```",
      );

      const checked = await check(run, green);

      expect(checked).toEqual({ ...green, result: { status: "green" } });
    },
    processWatchdog(1),
  );

  test(
    "a fenced code block containing backticks or closed by a longer fence with trailing whitespace passes, while a dash after the closing fence or an unclosed fence fails",
    async () => {
      const { commit, run } = repositoryAt();
      const quotedFence = commit(
        "feat: fenced block with quoted backticks",
        { "a.txt": "a" },
        ["```txt", "const marker = '```';", "\u2014", "```"].join("\n"),
      );
      const longerFence = commit(
        "feat: fenced block with longer closing fence",
        { "b.txt": "b" },
        ["```txt", "\u2014", "````  "].join("\n"),
      );
      const afterFence = commit(
        "feat: dash after fenced block",
        { "c.txt": "c" },
        ["```txt", "const marker = '```';", "```", "Prose \u2014 dash"].join(
          "\n",
        ),
      );
      const unclosedFence = commit(
        "feat: fenced block with trailing text on fence line",
        { "d.txt": "d" },
        ["```txt", "\u2014", "``` not a close"].join("\n"),
      );

      expect(await check(run, quotedFence)).toEqual({
        ...quotedFence,
        result: { status: "green" },
      });
      expect(await check(run, longerFence)).toEqual({
        ...longerFence,
        result: { status: "green" },
      });
      expect(await check(run, afterFence)).toMatchObject({
        ...afterFence,
        result: { status: "red", failed: "commit-message" },
      });
      expect(await check(run, unclosedFence)).toMatchObject({
        ...unclosedFence,
        result: { status: "red", failed: "commit-message" },
      });
    },
    processWatchdog(2),
  );

  test(
    "a stalled git show stops at its bound, names the limit, and leaves no worktree behind",
    async () => {
      const { root, commit, run } = repositoryAt();
      const target = commit("a commit whose git show hangs", { "a.txt": "a" });
      const bin = folder("check-commits-hung-git-");

      await inTemporaryFolder(async (temporary) => {
        const message = await whileGitHangs(bin, () =>
          refusal(check({ ...run, gitLimitMilliseconds: 150 }, target)),
        );
        expect(message).toBe(
          `git show did not finish within 150 ms while reading ${target.short}, so it has no verdict.`,
        );
        expect(readdirSync(temporary)).toEqual([]);
      });

      expect(worktreeLines(root)).toHaveLength(1);
    },
    processWatchdog(1),
  );
});
