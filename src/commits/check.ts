import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startChild, gitEnvironment } from "../../scripts/process-runner.ts";
import { doctor, formatDoctorReport } from "../doctor.ts";

const stopGraceMilliseconds = 200;
const gitLimitMilliseconds = 30_000;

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
  | { status: "red"; failed: Step | "commit-message"; output: string };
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
  readonly gitLimitMilliseconds?: number;
};

export class UnresolvedRevision extends Error {}

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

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

async function runGit(run: Run, args: readonly string[]) {
  const limit = run.gitLimitMilliseconds ?? gitLimitMilliseconds;
  const child = startChild(["git", ...args], {
    cwd: run.root,
    env: gitEnvironment(process.env),
    limitMilliseconds: limit,
    graceMilliseconds: stopGraceMilliseconds,
  });
  run.active.stop = child.stop;
  try {
    const { stdout, stderr, exitCode, signalCode, timedOut } =
      await child.finished;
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
  } finally {
    delete run.active.stop;
  }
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

const dashPattern = /[\u2013\u2014]/;
const dashRepair = "replace the dash with a full stop, comma, colon or `to`";
const openingFencePattern = /^ {0,3}(`{3,})[^`]*$/;
const closingFencePattern = /^ {0,3}(`{3,})[ \t]*$/;

function findClosingFence(text: string, from: number, fence: string): number {
  let search = from;
  while (search < text.length) {
    const found = text.indexOf(fence, search);
    if (found === -1) return -1;
    if (text[found - 1] !== "`" && text[found + fence.length] !== "`")
      return found;
    search = found + 1;
  }
  return -1;
}

function isClosingFence(line: string, openerLength: number): boolean {
  const match = closingFencePattern.exec(line);
  return match !== null && (match[1]?.length ?? 0) >= openerLength;
}

function stripInlineBackticks(text: string): string {
  let stripped = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`") {
      stripped += text[index];
      index += 1;
      continue;
    }
    let end = index;
    while (text[end] === "`") end += 1;
    const fence = text.slice(index, end);
    const close = findClosingFence(text, end, fence);
    if (close === -1) {
      stripped += fence;
      index = end;
    } else {
      index = close + fence.length;
    }
  }
  return stripped;
}

function findClosingFenceLine(
  lines: readonly string[],
  from: number,
  openerLength: number,
): number {
  for (let scan = from; scan < lines.length; scan += 1)
    if (isClosingFence(lines[scan] ?? "", openerLength)) return scan;
  return -1;
}

function flushInlineChunk(chunks: string[], current: string[]): void {
  if (current.length === 0) return;
  chunks.push(stripInlineBackticks(current.join("\n")));
  current.length = 0;
}

function stripFencedAndInlineBackticks(body: string): string {
  const lines = body.split(/\r?\n/);
  const chunks: string[] = [];
  const current: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const opened = openingFencePattern.exec(line);
    if (opened === null) {
      current.push(line);
      index += 1;
      continue;
    }
    flushInlineChunk(chunks, current);
    const closeIndex = findClosingFenceLine(
      lines,
      index + 1,
      opened[1]?.length ?? 0,
    );
    if (closeIndex === -1) {
      chunks.push(line);
      index += 1;
    } else {
      index = closeIndex + 1;
    }
  }
  flushInlineChunk(chunks, current);
  return chunks.join("\n");
}

function commitMessageDashFailure(
  subject: string,
  body: string,
): string | undefined {
  const places: string[] = [];
  if (dashPattern.test(stripInlineBackticks(subject))) places.push("subject");
  if (dashPattern.test(stripFencedAndInlineBackticks(body)))
    places.push("body");
  if (places.length === 0) return undefined;
  return `Commit message contains an em dash or en dash outside backticks in its ${places.join(" and ")}.`;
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
  haltIfStopped(run, commit);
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
      "worktree",
      "add",
      "--detach",
      "--quiet",
      dir,
      commit.sha,
    ]);
    admin = await adminFolderOf(run, dir);
    haltIfStopped(run, commit);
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
  const failed =
    result.failed === "commit-message"
      ? "commit message"
      : shown(result.failed);
  const repair =
    result.failed === "commit-message"
      ? dashRepair
      : `change ${short} itself so that ${failed} passes at that commit.`;
  print(run, `Failed: ${failed}`);
  print(run, `Repair: ${repair}`);
  print(
    run,
    `Rerun locally: CHECK_COMMITS_SINCE='${fixedPoint}' bun run check:commits '${sha}^@' ${sha} --root ${shellQuoted(root)}`,
  );
  const log = result.output.replace(/\n?$/, "\n");
  if (run.writeLog === undefined) emit(run, log);
  else run.writeLog(log);
}

async function failedRange(
  run: Run,
  revisions: { readonly base: string; readonly head: string },
  stderr: string,
): Promise<Error> {
  for (const [name, revision] of Object.entries(revisions))
    if (!(await runGit(run, ["rev-list", "--max-count=1", revision])).ok)
      return new UnresolvedRevision(
        `The ${name} revision ${revision} does not resolve to a commit in this repository (${stderr}).`,
      );
  return new Error(stderr);
}

async function commitsToCheck(
  run: Run,
  base: string,
  head: string,
): Promise<Commit[]> {
  const { fixedPoint } = run;
  const present = (
    await runGit(run, ["cat-file", "-e", `${fixedPoint}^{commit}`])
  ).ok;
  if (!present)
    print(
      run,
      `since ${fixedPoint} is not in this clone, so every commit in ${base}..${head} is checked.`,
    );
  const listed = await runGit(run, [
    "rev-list",
    "--reverse",
    "--no-commit-header",
    "--format=%H %h %s",
    head,
    ...(present ? [`^${fixedPoint}`] : []),
    "--not",
    base,
  ]);
  if (listed.timedOut)
    throw new Error(
      `git rev-list did not finish within ${listed.limit} ms while listing ${base}..${head}.`,
    );
  if (!listed.ok)
    throw await failedRange(run, { base, head }, listed.stderr.trim());
  return listed.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [sha = "", short = "", ...subject] = line.split(" ");
      return { sha, short, subject: subject.join(" ") };
    });
}

export type Verdict =
  | "green"
  | "red"
  | "message-red"
  | "not-ready"
  | "none"
  | "usage";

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
  const commits = await commitsToCheck(run, base, head);
  if (commits.length === 0) {
    print(
      run,
      `No commits in ${base}..${head} to check, so this gate checks nothing. Repair: name a base that ${head} is ahead of.`,
    );
    return { code: 1, verdict: "none" };
  }
  const started = performance.now();
  let red = 0;
  let stepRed = 0;
  for (const commit of commits) {
    const checked = await check(run, commit);
    haltIfStopped(run, commit);
    report(run, checked);
    if (checked.result.status === "red") {
      red += 1;
      if (checked.result.failed !== "commit-message") stepRed += 1;
    }
  }
  const seconds = (performance.now() - started) / 1000;
  const pace = ` in ${seconds.toFixed(1)} s, ${(seconds / commits.length).toFixed(1)} s per commit`;
  if (red > 0) {
    print(run, `${red} of ${commits.length} commits are red${pace}.`);
    return { code: 1, verdict: stepRed === 0 ? "message-red" : "red" };
  }
  print(run, `Checked ${commits.length} commits: all green${pace}.`);
  return { code: 0, verdict: "green" };
}

export async function main(argv: readonly string[], run: Run): Promise<number> {
  return (await checkRange(argv, run)).code;
}
