import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import {
  startChild,
  streamErrorMessage,
} from "../../scripts/process-runner.ts";
import { commitMessageDashFailure } from "./message.ts";

const stopGraceMilliseconds = 200;
const gitLimitMilliseconds = 30_000;

async function runStep(argv: readonly string[], dir: string, active: Active) {
  const child = startChild(argv, {
    cwd: dir,
    graceMilliseconds: stopGraceMilliseconds,
  });
  active.stop = child.stop;
  try {
    const finished = await child.finished;
    switch (finished.kind) {
      case "exited":
        return {
          exitCode: finished.exitCode,
          signalCode: finished.signalCode,
          output: finished.stdout + finished.stderr,
        };
      case "stream-error":
        throw new Error(`${argv.join(" ")} ${streamErrorMessage(finished)}`, {
          cause: finished.error,
        });
      default: {
        const unhandled: never = finished;
        throw new Error(`Unhandled child outcome: ${String(unhandled)}`);
      }
    }
  } finally {
    delete active.stop;
  }
}

const steps = [
  ["install", "--frozen-lockfile"],
  ["run", "typecheck"],
  ["run", "lint"],
] as const;

export type Commit = { sha: string; short: string; subject: string };
export type Checked = Commit & {
  result:
    | { status: "green" }
    | {
        status: "red";
        failed: (typeof steps)[number] | "commit-message";
        output: string;
      };
};

const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
export type StopSignal = (typeof signals)[number];
export type Active = { stop?: () => void; stoppedBy?: StopSignal };
export type Run = {
  readonly root: string;
  readonly fixedPoint: string;
  readonly active: Active;
  readonly write?: (text: string) => void;
  readonly writeLog?: (text: string) => void;
  readonly gitLimitMilliseconds?: number;
};

function isStopSignal(
  signal: NodeJS.Signals | number | null | undefined,
): signal is StopSignal {
  return signals.some((each) => each === signal);
}

function git(
  { root, active, gitLimitMilliseconds: limit }: Run,
  args: readonly string[],
) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: gitEnvironment(process.env),
    stdout: "pipe",
    stderr: "pipe",
    timeout: limit ?? gitLimitMilliseconds,
  });
  if (isStopSignal(result.signalCode)) active.stoppedBy ??= result.signalCode;
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

export async function runGit(run: Run, args: readonly string[]) {
  const limit = run.gitLimitMilliseconds ?? gitLimitMilliseconds;
  const child = startChild(["git", ...args], {
    cwd: run.root,
    env: gitEnvironment(process.env),
    limitMilliseconds: limit,
    graceMilliseconds: stopGraceMilliseconds,
  });
  run.active.stop = child.stop;
  try {
    const finished = await child.finished;
    switch (finished.kind) {
      case "exited": {
        const { stdout, stderr, exitCode, signalCode, timedOut } = finished;
        if (!timedOut && isStopSignal(signalCode))
          run.active.stoppedBy ??= signalCode;
        return {
          ok: !timedOut && signalCode === null && exitCode === 0,
          stdout,
          stderr,
          exitCode,
          signalCode,
          timedOut,
          limit,
        };
      }
      case "stream-error":
        throw new Error(
          `git ${args.join(" ")} ${streamErrorMessage(finished)}`,
          { cause: finished.error },
        );
      default: {
        const unhandled: never = finished;
        throw new Error(`Unhandled child outcome: ${String(unhandled)}`);
      }
    }
  } finally {
    delete run.active.stop;
  }
}

export function stepCommand(step: readonly string[]): string {
  return `bun ${step.join(" ")}`;
}

async function adminFolderOf(
  run: Run,
  dir: string,
): Promise<string | undefined> {
  if (!existsSync(join(dir, ".git"))) return undefined;
  const found = await runGit(run, [
    "-C",
    dir,
    "rev-parse",
    "--path-format=absolute",
    "--git-dir",
  ]);
  return found.ok ? found.stdout.trim() : undefined;
}

function pointsBackTo(admin: string, dir: string): boolean {
  const gitdir = join(admin, "gitdir");
  return (
    existsSync(gitdir) &&
    resolve(readFileSync(gitdir, "utf8").trim()) === join(dir, ".git")
  );
}

function release(run: Run, dir: string, admin: string | undefined): void {
  const owned = admin !== undefined && pointsBackTo(admin, dir);
  const removed = git(run, ["worktree", "remove", "--force", dir]).ok;
  rmSync(dir, { recursive: true, force: true });
  if (removed || admin === undefined || !existsSync(admin)) return;
  if (owned) rmSync(admin, { recursive: true, force: true });
  else
    process.stderr.write(
      `git worktree remove failed for ${dir}, and ${admin} no longer names it, so that registration stays. Repair: git worktree prune\n`,
    );
}

export function refuseStopped({ active }: Run, commit: Commit): void {
  if (active.stoppedBy !== undefined)
    throw new Error(
      `Stopped by ${active.stoppedBy} while checking ${commit.short}, so it has no verdict.`,
    );
}

async function commitMessage(
  run: Run,
  commit: Commit,
): Promise<{ readonly subject: string; readonly body: string }> {
  const shown = await runGit(run, [
    "show",
    "--no-patch",
    "--encoding=UTF-8",
    "--format=%s%x00%b",
    commit.sha,
  ]);
  refuseStopped(run, commit);
  if (shown.timedOut)
    throw new Error(
      `git show did not finish within ${shown.limit} ms while reading ${commit.short}, so it has no verdict.`,
    );
  if (shown.signalCode !== null)
    throw new Error(
      `git show was killed by ${shown.signalCode} while reading ${commit.short}, so it has no verdict.`,
    );
  if (!shown.ok) {
    const detail = shown.stderr.trim();
    throw new Error(
      detail === ""
        ? `git show exited ${shown.exitCode} while reading ${commit.short}, so it has no verdict.`
        : detail,
    );
  }
  const [subject = "", body = ""] = shown.stdout.split("\0");
  return { subject, body };
}

export async function check(run: Run, commit: Commit): Promise<Checked> {
  const message = await commitMessage(run, commit);
  const failure = commitMessageDashFailure(message.subject, message.body);
  if (failure !== undefined)
    return {
      ...commit,
      result: { status: "red", failed: "commit-message", output: failure },
    };
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-commits-")));
  let admin: string | undefined;
  try {
    const added = await runGit(run, [
      "-c",
      "core.hooksPath=/dev/null",
      "worktree",
      "add",
      "--detach",
      "--quiet",
      dir,
      commit.sha,
    ]);
    admin = await adminFolderOf(run, dir);
    refuseStopped(run, commit);
    if (added.timedOut)
      throw new Error(
        `git worktree add did not finish within ${added.limit} ms while checking ${commit.short}, so it has no verdict.`,
      );
    if (added.signalCode !== null)
      throw new Error(
        `git worktree add was killed by ${added.signalCode} while checking ${commit.short}, so it has no verdict.`,
      );
    if (!added.ok) throw new Error(added.stderr.trim());
    for (const step of steps) {
      const { exitCode, signalCode, output } = await runStep(
        [process.execPath, ...step],
        dir,
        run.active,
      );
      refuseStopped(run, commit);
      if (signalCode !== null)
        throw new Error(
          `${stepCommand(step)} was killed by ${signalCode} while checking ${commit.short}, so it has no verdict.`,
        );
      if (exitCode !== 0)
        return { ...commit, result: { status: "red", failed: step, output } };
    }
    return { ...commit, result: { status: "green" } };
  } finally {
    release(run, dir, admin);
  }
}
