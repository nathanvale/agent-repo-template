import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  gitEnvironment,
  runWithOwnTools,
  startChild,
} from "../../scripts/process-runner.ts";
import {
  hunksOf,
  patchText,
  place,
  quoted,
  replantRepair,
  type Source,
  sourceIn,
} from "./patch.ts";
import {
  type Fault,
  faultRecordsPath as recordsPath,
  parseFault,
  patchFolder,
  readRecords,
} from "./records.ts";
import { judged, testRun, type Verdict } from "./verdict.ts";

export { type Fault, readRecords } from "./records.ts";

const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
const active: { stop?: () => void; stoppedBy?: (typeof signals)[number] } = {};
const stepLimitVariable = "FAULT_REPLAY_STEP_SECONDS";
const defaultStepLimitSeconds = 300;
const gitMilliseconds = 4_000;
const snapshotAuthor = {
  GIT_AUTHOR_NAME: "fault-replay",
  GIT_AUTHOR_EMAIL: "fault-replay@localhost",
  GIT_COMMITTER_NAME: "fault-replay",
  GIT_COMMITTER_EMAIL: "fault-replay@localhost",
};

function git(
  root: string,
  args: readonly string[],
  extra: Readonly<Record<string, string>> = {},
) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...gitEnvironment(process.env), ...extra },
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
    timeout: gitMilliseconds,
    killSignal: "SIGKILL",
  });
  if (result.exitedDueToTimeout)
    throw new Error(
      `git ${args.join(" ")} did not finish within ${gitMilliseconds / 1000} s. Repair: run it by hand in ${root} to see where it waits, then run this command again.`,
    );
  return {
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

export function gitOrThrow(
  root: string,
  args: readonly string[],
  extra?: Readonly<Record<string, string>>,
): string {
  const result = git(root, args, extra);
  if (!result.ok)
    throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout;
}

function commitWorkingTreeInScratchIndex(root: string): string {
  const folder = mkdtempSync(join(tmpdir(), "fault-replay-index-"));
  try {
    const env = { GIT_INDEX_FILE: join(folder, "index") };
    gitOrThrow(root, ["read-tree", "HEAD"], env);
    gitOrThrow(root, ["add", "--all"], env);
    const tree = gitOrThrow(root, ["write-tree"], env).trim();
    if (tree === gitOrThrow(root, ["rev-parse", "HEAD^{tree}"]).trim())
      return gitOrThrow(root, ["rev-parse", "HEAD"]).trim();
    return gitOrThrow(
      root,
      ["commit-tree", tree, "-p", "HEAD", "-m", "fault-replay: working tree"],
      snapshotAuthor,
    ).trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function stepLimitMilliseconds(
  env: Readonly<Record<string, string | undefined>>,
): number {
  const given = env[stepLimitVariable];
  if (given === undefined || given === "")
    return defaultStepLimitSeconds * 1000;
  const seconds = Number(given);
  if (!Number.isFinite(seconds) || seconds <= 0)
    throw new Error(
      `${stepLimitVariable} is ${quoted(given)}. Repair: set it to a positive number of seconds, or unset it for ${defaultStepLimitSeconds} s.`,
    );
  return seconds * 1000;
}

class StepTimedOut extends Error {
  constructor(readonly step: string) {
    super(`${step} did not finish within its limit.`);
  }
}

export class StoppedBySignal extends Error {
  constructor(
    readonly signal: (typeof signals)[number],
    id: string,
  ) {
    super(`Stopped by ${signal} while replaying ${id}, so it has no verdict.`);
  }
}

function haltIfStopped(id: string): void {
  if (active.stoppedBy !== undefined)
    throw new StoppedBySignal(active.stoppedBy, id);
}

async function step(
  id: string,
  cwd: string,
  argv: readonly string[],
  limitMilliseconds: number,
  without?: readonly string[],
) {
  const { exitCode, signalCode, timedOut, output } =
    argv[0] === "git"
      ? await (async () => {
          const child = startChild(argv, {
            cwd,
            env: gitEnvironment(process.env),
            limitMilliseconds,
          });
          active.stop = child.stop;
          try {
            const finished = await child.finished;
            return {
              ...finished,
              output: finished.stdout + finished.stderr,
            };
          } finally {
            delete active.stop;
          }
        })()
      : await runWithOwnTools(argv, cwd, active, {
          limitMilliseconds,
          without,
        });
  haltIfStopped(id);
  const shown = argv.filter((arg) => !arg.startsWith("--reporter")).join(" ");
  if (timedOut) throw new StepTimedOut(shown);
  if (signalCode !== null)
    throw new Error(
      `${shown} was killed by ${signalCode} while replaying ${id}, so it has no verdict.`,
    );
  return { passed: exitCode === 0, output };
}

function testArgs(fault: Fault): string[] {
  return ["test", `./${fault.testFile}`, "-t", fault.title];
}

function sourceAt(root: string, base: string): Source {
  return {
    read: (path) => {
      const shown = git(root, ["cat-file", "blob", `${base}:${path}`]);
      return shown.ok ? shown.stdout : undefined;
    },
    holding: (line) => {
      const found = git(root, ["grep", "-l", "-z", "-F", "-e", line, base]);
      if (found.exitCode === 1) return [];
      if (!found.ok)
        throw new Error(
          `git grep -l -F -e ${quoted(line)} ${base} failed: ${found.stderr.trim()}. Repair: run it by hand in ${root} to see why, then run this command again.`,
        );
      return found.stdout
        .split("\0")
        .filter((path) => path !== "")
        .map((path) => path.slice(base.length + 1));
    },
  };
}

async function removeWorktree(
  root: string,
  folder: string,
  dir: string,
  limitMilliseconds: number,
): Promise<void> {
  const worktree = (argv: readonly string[]) =>
    startChild(["git", "worktree", ...argv], {
      cwd: root,
      env: gitEnvironment(process.env),
      limitMilliseconds,
    }).finished;
  const removed = await worktree(["remove", "--force", dir]);
  rmSync(folder, { recursive: true, force: true });
  if (removed.timedOut || removed.exitCode !== 0) await worktree(["prune"]);
}

export async function replay(
  root: string,
  fault: Fault,
  commit: string,
  limitMilliseconds: number,
): Promise<Verdict> {
  const patch = patchText(root, fault);
  const folder = mkdtempSync(join(tmpdir(), "fault-replay-"));
  const dir = join(folder, "tree");
  const inTree = (argv: readonly string[], without?: readonly string[]) =>
    step(fault.id, dir, argv, limitMilliseconds, without);
  try {
    const added = await step(
      fault.id,
      root,
      ["git", "worktree", "add", "--detach", "--quiet", dir, commit],
      limitMilliseconds,
    );
    if (!added.passed) throw new Error(added.output.trim());
    const listed = await inTree(["git", "ls-files", "-z"]);
    if (!listed.passed) throw new Error(listed.output.trim());
    const tracked = new Set(listed.output.split("\0").filter((p) => p !== ""));
    const placement = place(fault.patch, patch, sourceIn(dir, tracked));
    if (placement.kind === "refused")
      return { kind: "STALE", output: placement.cause };
    const installed = await inTree([
      process.execPath,
      "install",
      "--frozen-lockfile",
    ]);
    if (!installed.passed)
      throw new Error(
        `bun install --frozen-lockfile failed while replaying ${fault.id}:\n${installed.output}`,
      );
    const tested = async (name: string) => {
      const report = join(folder, `${name}.xml`);
      const args = ["--reporter=junit", `--reporter-outfile=${report}`];
      return testRun(
        await inTree(
          [process.execPath, ...testArgs(fault), ...args],
          ["npm_lifecycle_event"],
        ),
        report,
      );
    };
    const faulted = () => {
      for (const [path, text] of placement.files)
        writeFileSync(join(dir, path), text);
      return tested("patched");
    };
    return await judged(await tested("clean"), faulted, fault.removesBound);
  } catch (error) {
    if (error instanceof StepTimedOut)
      return { kind: "TIMEOUT", step: error.step };
    throw error;
  } finally {
    await removeWorktree(root, folder, dir, limitMilliseconds);
  }
}

function formatReport(
  fault: Fault,
  verdict: Verdict,
  seconds: number,
  limitMilliseconds: number,
): string {
  const took = `in ${seconds.toFixed(1)} s`;
  const shown = `bun test ./${fault.testFile} -t ${quoted(fault.title)}`;
  const done = `Done when bun run fault-replay ${fault.id} passes.`;
  switch (verdict.kind) {
    case "KILLED":
      return `KILLED ${fault.id} ${took}. Failed: ${verdict.failing.join(" | ")}\n`;
    case "SURVIVED":
      return [
        `SURVIVED ${fault.id} ${took}. ${shown} passed with ${fault.patch} applied, so no test catches this planted fault.`,
        `Repair: change ${fault.testFile} so that test fails with the patch applied. ${done}`,
        "",
      ].join("\n");
    case "STALE":
      return [
        `STALE ${fault.id} ${took}. ${fault.patch} no longer applies at this head.`,
        verdict.output.replace(/\n?$/, ""),
        replantRepair(fault),
        "",
      ].join("\n");
    case "BROKEN":
      return [
        `BROKEN ${fault.id} ${took}. ${shown} ${verdict.cause}`,
        verdict.output.replace(/\n?$/, ""),
        `Repair: make that test pass without the patch, and fail by its own check with it, not by a timeout or a test file that does not load. ${done}`,
        "",
      ].join("\n");
    case "TIMEOUT":
      return [
        `TIMEOUT ${fault.id} ${took}. ${verdict.step} did not finish within ${limitMilliseconds / 1000} s, so the planted fault has no verdict.`,
        `Repair: run that step by hand to see where it hangs, or raise ${stepLimitVariable}. ${done}`,
        "",
      ].join("\n");
  }
}

export function report(
  fault: Fault,
  verdict: Verdict,
  seconds: number,
  limitMilliseconds: number,
): void {
  process.stdout.write(
    formatReport(fault, verdict, seconds, limitMilliseconds),
  );
}

const recordFields = [
  "id",
  "patch",
  "testFile",
  "title",
  "source",
  "removesBound",
] as const;

function recordKey(entry: unknown): string {
  const own = new Map<string, unknown>(
    typeof entry === "object" && entry !== null ? Object.entries(entry) : [],
  );
  return JSON.stringify(recordFields.map((name) => own.get(name)));
}

export function faultsTouchedSince(root: string, base: string): string[] {
  if (!git(root, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).ok)
    throw new Error(
      `${base} is not a commit in this repository. Repair: pass a commit or branch, such as origin/main.`,
    );
  const changed = new Set(
    gitOrThrow(root, [
      "diff",
      "--name-only",
      "--no-renames",
      "-z",
      base,
      "HEAD",
    ])
      .split("\0")
      .filter((path) => path !== ""),
  );
  const recordsChanged = changed.has(recordsPath);
  const before = recordsChanged
    ? git(root, ["show", `${base}:${recordsPath}`])
    : undefined;
  const earlier: unknown = before?.ok ? JSON.parse(before.stdout) : [];
  const recordedBefore = new Set(
    (Array.isArray(earlier) ? earlier : []).map(recordKey),
  );
  const recordChanged = (fault: Fault): boolean =>
    recordsChanged && !recordedBefore.has(recordKey(fault));
  const atBase = sourceAt(root, base);
  const patched = (fault: Fault): string[] => {
    const text = patchText(root, fault);
    const placement = place(fault.patch, text, atBase);
    return [
      ...hunksOf(text).map(({ path }) => path),
      ...(placement.kind === "placed"
        ? placement.files.keys()
        : placement.candidates),
    ];
  };
  return readRecords(root)
    .filter(
      (fault) =>
        recordChanged(fault) ||
        changed.has(fault.patch) ||
        changed.has(fault.testFile) ||
        patched(fault).some((path) => changed.has(path)),
    )
    .map(({ id }) => id);
}

export type ReplayOutcome =
  | { readonly kind: "unknown"; readonly unknown: readonly string[] }
  | { readonly kind: "empty" }
  | {
      readonly kind: "done";
      readonly passed: boolean;
      readonly killed: number;
      readonly total: number;
      readonly verdicts: readonly {
        readonly id: string;
        readonly kind: Verdict["kind"];
      }[];
      readonly output: string;
    }
  | {
      readonly kind: "aborted";
      readonly error: unknown;
      readonly killed: number;
      readonly total: number;
      readonly verdicts: readonly {
        readonly id: string;
        readonly kind: Verdict["kind"];
      }[];
      readonly output: string;
    };

export async function runReplay(
  root: string,
  ids: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<ReplayOutcome> {
  const faults = readRecords(root);
  const unknown = ids.filter((id) => !faults.some((fault) => fault.id === id));
  if (unknown.length > 0) return { kind: "unknown", unknown };
  const chosen =
    ids.length === 0 ? faults : faults.filter(({ id }) => ids.includes(id));
  if (chosen.length === 0) return { kind: "empty" };
  const limitMilliseconds = stepLimitMilliseconds(env);
  const commit = commitWorkingTreeInScratchIndex(root);
  const started = performance.now();
  let killed = 0;
  const chunks: string[] = [];
  const verdicts: { readonly id: string; readonly kind: Verdict["kind"] }[] =
    [];
  const prior = signals.map(
    (signal) => [signal, process.listeners(signal)] as const,
  );
  const listeners = signals.map((signal) => {
    process.removeAllListeners(signal);
    const onSignal = () => {
      active.stoppedBy ??= signal;
      process.exitCode = 128 + constants.signals[active.stoppedBy];
      active.stop?.();
    };
    process.on(signal, onSignal);
    return [signal, onSignal] as const;
  });
  try {
    for (const fault of chosen) {
      const begun = performance.now();
      const verdict = await replay(root, fault, commit, limitMilliseconds);
      haltIfStopped(fault.id);
      chunks.push(
        formatReport(
          fault,
          verdict,
          (performance.now() - begun) / 1000,
          limitMilliseconds,
        ),
      );
      verdicts.push({ id: fault.id, kind: verdict.kind });
      if (verdict.kind === "KILLED") killed += 1;
    }
  } catch (error) {
    if (error instanceof StoppedBySignal) throw error;
    return {
      kind: "aborted",
      error,
      killed,
      total: chosen.length,
      verdicts,
      output: chunks.join(""),
    };
  } finally {
    for (const [signal, onSignal] of listeners) process.off(signal, onSignal);
    for (const [signal, saved] of prior)
      for (const listener of saved) process.on(signal, listener);
    delete active.stoppedBy;
  }
  const seconds = (performance.now() - started) / 1000;
  chunks.push(
    `${killed} of ${chosen.length} planted faults KILLED in ${seconds.toFixed(1)} s, ${(seconds / chosen.length).toFixed(1)} s per fault, with Bun ${Bun.version}.\n`,
  );
  return {
    kind: "done",
    passed: killed === chosen.length,
    killed,
    total: chosen.length,
    verdicts,
    output: chunks.join(""),
  };
}

export async function replayAll(
  root: string,
  ids: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  const outcome = await runReplay(root, ids, env);
  if (outcome.kind === "unknown") {
    process.stderr.write(
      `No fault record ${outcome.unknown.join(", ")} in ${recordsPath}. Repair: pass an id that file lists.\n`,
    );
    return 2;
  }
  if (outcome.kind === "empty") {
    process.stdout.write(
      `${recordsPath} has no fault record, so this gate checks nothing. Repair: add one with bun run planted-fault:add, or remove the fault-replay gate.\n`,
    );
    return 1;
  }
  if (outcome.kind === "aborted") {
    if (outcome.output !== "") process.stdout.write(outcome.output);
    throw outcome.error;
  }
  process.stdout.write(outcome.output);
  return outcome.passed ? 0 : 1;
}

export type PreparedPlantedFault =
  | {
      readonly kind: "ready";
      readonly fault: Fault;
      readonly reverse: string;
      readonly sourcePath: string;
    }
  | {
      readonly kind: "unchanged";
      readonly short: string;
      readonly sourcePath: string;
    };

export function preparePlantedFault(
  root: string,
  sha: string,
  sourcePath: string,
  testFile: string,
  title: string,
): PreparedPlantedFault {
  const full = gitOrThrow(root, [
    "rev-parse",
    "--verify",
    `${sha}^{commit}`,
  ]).trim();
  const short = gitOrThrow(root, ["rev-parse", "--short", full]).trim();
  const subject = gitOrThrow(root, ["log", "-1", "--format=%s", full]).trim();
  const reverse = gitOrThrow(root, [
    "diff",
    full,
    `${full}^`,
    "--",
    sourcePath,
  ]);
  if (reverse === "") return { kind: "unchanged", short, sourcePath };
  const id = `${short}-${basename(sourcePath).replace(/\.[^.]+$/, "")}`;
  const fault = parseFault(
    {
      id,
      patch: `${patchFolder}/${id}.patch`,
      testFile,
      title,
      source: `${short} ${subject}`,
    },
    "planted-fault:add",
    root,
  );
  return {
    kind: "ready",
    fault,
    reverse,
    sourcePath,
  };
}

function addPlantedFault(
  root: string,
  sha: string,
  sourcePath: string,
  testFile: string,
  title: string,
) {
  const prepared = preparePlantedFault(root, sha, sourcePath, testFile, title);
  if (prepared.kind !== "ready") return prepared;
  const faults = readRecords(root);
  const { fault, reverse } = prepared;
  if (faults.some(({ id }) => id === fault.id))
    return {
      kind: "duplicate" as const,
      id: fault.id,
      patch: fault.patch,
      sourcePath,
    };
  mkdirSync(join(root, patchFolder), { recursive: true });
  writeFileSync(join(root, fault.patch), reverse);
  writeFileSync(
    join(root, recordsPath),
    `${JSON.stringify([...faults, fault], null, 2)}\n`,
  );
  return { kind: "added" as const, fault };
}

export function add(root: string, argv: readonly string[]): number {
  const [sha, sourcePath, testFile, title] = argv;
  if (
    sha === undefined ||
    sourcePath === undefined ||
    testFile === undefined ||
    title === undefined
  ) {
    process.stderr.write(
      "Usage: bun run planted-fault:add <fix sha> <source path> <test file> <title>\n",
    );
    return 2;
  }
  const outcome = addPlantedFault(root, sha, sourcePath, testFile, title);
  if (outcome.kind === "unchanged") {
    process.stderr.write(
      `${outcome.short} does not change ${outcome.sourcePath}. Repair: pass a path that git diff --name-only ${outcome.short}^ ${outcome.short} lists.\n`,
    );
    return 2;
  }
  if (outcome.kind === "duplicate") {
    process.stderr.write(
      `${recordsPath} already lists ${outcome.id}. Repair: plant it again by hand, run git diff -- ${quoted(outcome.sourcePath)} > ${quoted(outcome.patch)}, then undo the planted edit; or add the new record by hand under another id.\n`,
    );
    return 2;
  }
  process.stdout.write(
    `Added ${outcome.fault.id}. Replay it: bun run fault-replay ${outcome.fault.id}\n`,
  );
  return 0;
}
