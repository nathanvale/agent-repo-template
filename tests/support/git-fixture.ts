import { mkdirSync } from "node:fs";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import { write } from "./fixture-files.ts";

// Platform: a hosted 3-core Mac took over 4 seconds for a one-file git commit on 2026-12-29 (macOS nightly run 52409842830).
const hostedMac = process.platform === "darwin" && process.env.CI === "true";
export const gitMilliseconds = hostedMac ? 15_000 : 4_000;

export const gitEnv = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
  GIT_CONFIG_KEY_1: "gc.auto",
  GIT_CONFIG_VALUE_1: "0",
  GIT_CONFIG_PARAMETERS: "",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

export function inherited(): Record<string, string | undefined> {
  return gitEnvironment(process.env);
}

export function gitResult(root: string, ...args: string[]) {
  return gitWithin(gitMilliseconds, root, args);
}

function gitWithin(
  milliseconds: number,
  root: string,
  args: readonly string[],
) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...inherited(), ...gitEnv },
    stdout: "pipe",
    stderr: "pipe",
    timeout: milliseconds,
    killSignal: "SIGKILL",
  });
  if (result.exitedDueToTimeout)
    throw Object.assign(
      new Error(
        `git ${args.join(" ")} did not exit within ${milliseconds} ms.`,
      ),
      { name: "TimeoutError" },
    );
  return result;
}

export function gitOutput(root: string, ...args: string[]): string {
  const result = gitResult(root, ...args);
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString();
}

const checkoutMilliseconds = 20_000;

export function gitCheckout(root: string, commit: string): void {
  const args = ["checkout", "--quiet", "--detach", commit];
  const result = gitWithin(checkoutMilliseconds, root, args);
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
}

export function git(root: string, ...args: string[]): string {
  return gitOutput(root, ...args).trim();
}

export function initRepository(root: string): void {
  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch=main");
}

export function commitIn(
  root: string,
  subject: string,
  changes: Record<string, string | null>,
  body?: string,
) {
  for (const [path, content] of Object.entries(changes))
    if (content === null) git(root, "rm", "--quiet", "--", path);
    else {
      write(root, path, content);
      git(root, "add", "--", path);
    }
  const message =
    body === undefined ? ["-m", subject] : ["-m", subject, "-m", body];
  git(root, "commit", "--no-verify", "--quiet", "--allow-empty", ...message);
  return {
    sha: git(root, "rev-parse", "HEAD"),
    short: git(root, "rev-parse", "--short", "HEAD"),
  };
}

export function commit(
  root: string,
  subject: string,
  changes: Record<string, string | null>,
): string {
  return commitIn(root, subject, changes).short;
}

export function worktreeLines(root: string): string[] {
  return git(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "));
}

export function worktrees(root: string): string[] {
  return worktreeLines(root).map((line) => line.slice("worktree ".length));
}
