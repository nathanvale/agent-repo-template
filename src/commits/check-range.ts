import { doctor, formatDoctorReport } from "../doctor/doctor.ts";
import {
  check,
  type Checked,
  type Commit,
  refuseStopped,
  type Run,
  runGit,
  stepCommand,
} from "./check.ts";
import { dashRepair } from "./message.ts";

export class UnresolvedRevision extends Error {}

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function emit(run: Run, text: string): void {
  if (run.write === undefined) process.stdout.write(text);
  else run.write(text);
}

function print(run: Run, line: string): void {
  emit(run, `${line}\n`);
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
      : stepCommand(result.failed);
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
    refuseStopped(run, commit);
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
