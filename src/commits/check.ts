import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  startChild,
  withoutRepositoryLocation,
} from "../../scripts/process-runner.ts";
import { doctor, formatDoctorReport } from "../doctor.ts";

const stopGraceMilliseconds = 200;

async function runStep(argv: readonly string[], dir: string, active: Active) {
  const child = startChild(argv, {
    cwd: dir,
    graceMilliseconds: stopGraceMilliseconds,
  });
  active.stop = child.stop;
  try {
    const { stdout, stderr, exitCode, signalCode } = await child.finished;
    return { exitCode, signalCode, output: stdout + stderr };
  } finally {
    delete active.stop;
  }
}

const steps = [
  ["install", "--frozen-lockfile"],
  ["run", "typecheck"],
  ["run", "lint"],
] as const;

export type Step = (typeof steps)[number];
export type Commit = { sha: string; short: string; subject: string };
export type Result =
  | { status: "green" }
  | { status: "red"; failed: Step; output: string };
export type Checked = Commit & { result: Result };

const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
export type StopSignal = (typeof signals)[number];
export type Active = { stop?: () => void; stoppedBy?: StopSignal };
export type Run = {
  readonly root: string;
  readonly fixedPoint: string;
  readonly active: Active;
  readonly write?: (text: string) => void;
  readonly writeLog?: (text: string) => void;
};

export class UnresolvedRevision extends Error {}

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function isStopSignal(
  signal: NodeJS.Signals | number | undefined,
): signal is StopSignal {
  return signals.some((each) => each === signal);
}

function git({ root, active }: Run, args: readonly string[]) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: withoutRepositoryLocation(process.env),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (isStopSignal(result.signalCode)) active.stoppedBy ??= result.signalCode;
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function shown(step: Step): string {
  return `bun ${step.join(" ")}`;
}

function emit(run: Run, text: string): void {
  if (run.write === undefined) process.stdout.write(text);
  else run.write(text);
}

function print(run: Run, line: string): void {
  emit(run, `${line}\n`);
}

function adminFolderOf(run: Run, dir: string): string | undefined {
  if (!existsSync(join(dir, ".git"))) return undefined;
  const found = git(run, [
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

export function release(
  run: Run,
  dir: string,
  admin: string | undefined,
): void {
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

function haltIfStopped({ active }: Run, commit: Commit): void {
  if (active.stoppedBy !== undefined)
    throw new Error(
      `Stopped by ${active.stoppedBy} while checking ${commit.short}, so it has no verdict.`,
    );
}

export async function check(run: Run, commit: Commit): Promise<Checked> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-commits-")));
  let admin: string | undefined;
  try {
    const added = git(run, [
      "worktree",
      "add",
      "--detach",
      "--quiet",
      dir,
      commit.sha,
    ]);
    admin = adminFolderOf(run, dir);
    haltIfStopped(run, commit);
    if (!added.ok) throw new Error(added.stderr.trim());
    for (const step of steps) {
      const { exitCode, signalCode, output } = await runStep(
        [process.execPath, ...step],
        dir,
        run.active,
      );
      haltIfStopped(run, commit);
      if (signalCode !== null)
        throw new Error(
          `${shown(step)} was killed by ${signalCode} while checking ${commit.short}, so it has no verdict.`,
        );
      if (exitCode !== 0)
        return { ...commit, result: { status: "red", failed: step, output } };
    }
    return { ...commit, result: { status: "green" } };
  } finally {
    release(run, dir, admin);
  }
}

function report(run: Run, { sha, short, subject, result }: Checked): void {
  const { fixedPoint, root } = run;
  if (result.status === "green") {
    print(run, `GREEN ${short} ${subject}`);
    return;
  }
  print(run, `RED ${short} ${subject}`);
  print(run, `Failed: ${shown(result.failed)}`);
  print(
    run,
    `Repair: change ${short} itself so that ${shown(result.failed)} passes at that commit.`,
  );
  print(
    run,
    `Rerun locally: CHECK_COMMITS_SINCE='${fixedPoint}' bun run check:commits '${sha}^@' ${sha} --root ${shellQuoted(root)}`,
  );
  const log = result.output.replace(/\n?$/, "\n");
  if (run.writeLog === undefined) emit(run, log);
  else run.writeLog(log);
}

function failedRange(
  run: Run,
  revisions: { readonly base: string; readonly head: string },
  stderr: string,
): Error {
  for (const [name, revision] of Object.entries(revisions))
    if (!git(run, ["rev-list", "--max-count=1", revision]).ok)
      return new UnresolvedRevision(
        `The ${name} revision ${revision} does not resolve to a commit in this repository (${stderr}).`,
      );
  return new Error(stderr);
}

function commitsToCheck(run: Run, base: string, head: string): Commit[] {
  const { fixedPoint } = run;
  const present = git(run, ["cat-file", "-e", `${fixedPoint}^{commit}`]).ok;
  if (!present)
    print(
      run,
      `since ${fixedPoint} is not in this clone, so every commit in ${base}..${head} is checked.`,
    );
  const listed = git(run, [
    "rev-list",
    "--reverse",
    "--no-commit-header",
    "--format=%H %h %s",
    head,
    ...(present ? [`^${fixedPoint}`] : []),
    "--not",
    base,
  ]);
  if (!listed.ok) throw failedRange(run, { base, head }, listed.stderr.trim());
  return listed.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = "", short = "", ...subject] = line.split(" ");
      return { sha, short, subject: subject.join(" ") };
    });
}

export type Verdict = "green" | "red" | "not-ready" | "none" | "usage";

export async function checkRange(
  argv: readonly string[],
  run: Run,
): Promise<{ readonly code: number; readonly verdict: Verdict }> {
  const [base, head = "HEAD"] = argv;
  if (base === undefined) {
    process.stderr.write("Usage: bun run check:commits <base> [head]\n");
    return { code: 2, verdict: "usage" };
  }
  const readiness = await doctor(run.root);
  emit(run, formatDoctorReport(readiness));
  if (!readiness.ready) {
    print(run, "Refused: repair the doctor's FAIL lines, then rerun.");
    return { code: 1, verdict: "not-ready" };
  }
  const commits = commitsToCheck(run, base, head);
  if (commits.length === 0) {
    print(
      run,
      `No commits in ${base}..${head} to check, so this gate checks nothing. Repair: name a base that ${head} is ahead of.`,
    );
    return { code: 1, verdict: "none" };
  }
  const started = performance.now();
  let red = 0;
  for (const commit of commits) {
    const checked = await check(run, commit);
    haltIfStopped(run, commit);
    report(run, checked);
    if (checked.result.status === "red") red += 1;
  }
  const seconds = (performance.now() - started) / 1000;
  const pace = ` in ${seconds.toFixed(1)} s, ${(seconds / commits.length).toFixed(1)} s per commit`;
  if (red > 0) {
    print(run, `${red} of ${commits.length} commits are red${pace}.`);
    return { code: 1, verdict: "red" };
  }
  print(run, `Checked ${commits.length} commits: all green${pace}.`);
  return { code: 0, verdict: "green" };
}

export async function main(argv: readonly string[], run: Run): Promise<number> {
  return (await checkRange(argv, run)).code;
}
