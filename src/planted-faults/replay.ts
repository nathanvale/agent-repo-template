import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import {
  runWithOwnTools,
  startChild,
  streamErrorMessage,
} from "../../scripts/process-runner.ts";
import { commitWorkingTreeInScratchIndex } from "./git.ts";
import { patchText, place, quoted, replantRepair, sourceIn } from "./patch.ts";
import {
  type Fault,
  faultRecordsFolder,
  readRecordsOrThrow,
} from "./records.ts";
import { judged, testRun, type Verdict } from "./verdict.ts";

export { type Fault } from "./records.ts";

const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
type Tracker = { stop?: () => void };
const active: {
  readonly running: Set<Tracker>;
  stoppedBy?: (typeof signals)[number];
} = { running: new Set() };
const stepLimitVariable = "FAULT_REPLAY_STEP_SECONDS";
const defaultStepLimitSeconds = 300;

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
  tracker: Tracker,
  without?: readonly string[],
) {
  haltIfStopped(id);
  const outcome =
    argv[0] === "git"
      ? await (async () => {
          const child = startChild(argv, {
            cwd,
            env: gitEnvironment(process.env),
            limitMilliseconds,
          });
          tracker.stop = child.stop;
          try {
            const finished = await child.finished;
            return {
              ...finished,
              output: finished.stdout + finished.stderr,
            };
          } finally {
            delete tracker.stop;
          }
        })()
      : await runWithOwnTools(argv, cwd, tracker, {
          limitMilliseconds,
          without,
        });
  haltIfStopped(id);
  const shown = argv.filter((arg) => !arg.startsWith("--reporter")).join(" ");
  switch (outcome.kind) {
    case "exited":
      if (outcome.timedOut) throw new StepTimedOut(shown);
      if (outcome.signalCode !== null)
        throw new Error(
          `${shown} was killed by ${outcome.signalCode} while replaying ${id}, so it has no verdict.`,
        );
      return { passed: outcome.exitCode === 0, output: outcome.output };
    case "stream-error":
      throw new Error(
        `${shown} ${streamErrorMessage({ ...outcome, stdout: outcome.output, stderr: "" })} while replaying ${id}`,
        { cause: outcome.error },
      );
    default: {
      const unhandled: never = outcome;
      throw new Error(`Unhandled child outcome: ${String(unhandled)}`);
    }
  }
}

function testArgs(fault: Fault): string[] {
  return ["test", `./${fault.testFile}`, "-t", fault.title];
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
  switch (removed.kind) {
    case "exited":
      if (removed.timedOut || removed.exitCode !== 0) await worktree(["prune"]);
      break;
    case "stream-error":
      await worktree(["prune"]);
      break;
    default: {
      const unhandled: never = removed;
      throw new Error(`Unhandled child outcome: ${String(unhandled)}`);
    }
  }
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
  const tracker: Tracker = {};
  active.running.add(tracker);
  const inTree = (argv: readonly string[], without?: readonly string[]) =>
    step(fault.id, dir, argv, limitMilliseconds, tracker, without);
  try {
    const added = await step(
      fault.id,
      root,
      [
        "git",
        "-c",
        "core.hooksPath=/dev/null",
        "worktree",
        "add",
        "--detach",
        "--quiet",
        dir,
        commit,
      ],
      limitMilliseconds,
      tracker,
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
    active.running.delete(tracker);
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

export const jobsLimit = 64;

type Replayed = {
  readonly fault: Fault;
  readonly verdict: Verdict;
  readonly seconds: number;
};

async function replayQueue(
  root: string,
  chosen: readonly Fault[],
  commit: string,
  limitMilliseconds: number,
  jobs: number,
): Promise<{
  readonly replayed: readonly (Replayed | undefined)[];
  readonly failure?: { readonly error: unknown };
  readonly stoppedAt?: number;
}> {
  const replayed: (Replayed | undefined)[] = chosen.map(() => undefined);
  let next = 0;
  let failure: { readonly error: unknown } | undefined;
  let stoppedAt: number | undefined;
  const stopped = (index: number) => {
    stoppedAt = Math.min(stoppedAt ?? index, index);
  };
  const worker = async () => {
    while (failure === undefined && active.stoppedBy === undefined) {
      const index = next;
      next += 1;
      const fault = chosen[index];
      if (fault === undefined) return;
      const begun = performance.now();
      try {
        const verdict = await replay(root, fault, commit, limitMilliseconds);
        if (active.stoppedBy !== undefined) stopped(index);
        else
          replayed[index] = {
            fault,
            verdict,
            seconds: (performance.now() - begun) / 1000,
          };
      } catch (error) {
        if (error instanceof StoppedBySignal || active.stoppedBy !== undefined)
          stopped(index);
        else failure ??= { error };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(jobs, chosen.length) }, worker),
  );
  return {
    replayed,
    ...(failure === undefined ? {} : { failure }),
    ...(stoppedAt === undefined ? {} : { stoppedAt }),
  };
}

export async function runReplay(
  root: string,
  ids: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  jobs = 1,
): Promise<ReplayOutcome> {
  if (!Number.isInteger(jobs) || jobs < 1 || jobs > jobsLimit)
    throw new Error(
      `--jobs is ${String(jobs)}. Repair: pass a whole number from 1 to ${jobsLimit}.`,
    );
  const faults = readRecordsOrThrow(root);
  const byId = new Map<string, Fault>(faults.map((fault) => [fault.id, fault]));
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length > 0) return { kind: "unknown", unknown };
  const chosen =
    ids.length === 0
      ? faults
      : [...new Set(ids)].flatMap((id) => {
          const fault = byId.get(id);
          return fault === undefined ? [] : [fault];
        });
  if (chosen.length === 0) return { kind: "empty" };
  const limitMilliseconds = stepLimitMilliseconds(env);
  const commit = commitWorkingTreeInScratchIndex(root);
  const started = performance.now();
  const prior = signals.map(
    (signal) => [signal, process.listeners(signal)] as const,
  );
  const listeners = signals.map((signal) => {
    process.removeAllListeners(signal);
    const onSignal = () => {
      active.stoppedBy ??= signal;
      process.exitCode = 128 + constants.signals[active.stoppedBy];
      for (const tracker of active.running) tracker.stop?.();
    };
    process.on(signal, onSignal);
    return [signal, onSignal] as const;
  });
  const workers = Math.min(jobs, chosen.length);
  let queued: Awaited<ReturnType<typeof replayQueue>>;
  try {
    queued = await replayQueue(
      root,
      chosen,
      commit,
      limitMilliseconds,
      workers,
    );
    const signal = active.stoppedBy;
    if (signal !== undefined)
      throw new StoppedBySignal(
        signal,
        chosen[queued.stoppedAt ?? chosen.length - 1]?.id ?? "",
      );
  } finally {
    for (const [signal, onSignal] of listeners) process.off(signal, onSignal);
    for (const [signal, saved] of prior)
      for (const listener of saved) process.on(signal, listener);
    delete active.stoppedBy;
  }
  const done = queued.replayed.filter((entry) => entry !== undefined);
  const chunks = done.map(({ fault, verdict, seconds }) =>
    formatReport(fault, verdict, seconds, limitMilliseconds),
  );
  const verdicts = done.map(({ fault, verdict }) => ({
    id: fault.id,
    kind: verdict.kind,
  }));
  const killed = verdicts.filter((entry) => entry.kind === "KILLED").length;
  if (queued.failure !== undefined)
    return {
      kind: "aborted",
      error: queued.failure.error,
      killed,
      total: chosen.length,
      verdicts,
      output: chunks.join(""),
    };
  const seconds = (performance.now() - started) / 1000;
  const parallel = workers > 1 ? `, ${workers} at a time` : "";
  chunks.push(
    `${killed} of ${chosen.length} planted faults KILLED in ${seconds.toFixed(1)} s, ${(seconds / chosen.length).toFixed(1)} s per fault, with Bun ${Bun.version}${parallel}.\n`,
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
  jobs = 1,
): Promise<number> {
  const outcome = await runReplay(root, ids, env, jobs);
  if (outcome.kind === "unknown") {
    process.stderr.write(
      `No fault record ${outcome.unknown.join(", ")} in ${faultRecordsFolder}. Repair: pass an id that folder lists.\n`,
    );
    return 2;
  }
  if (outcome.kind === "empty") {
    process.stdout.write(
      `${faultRecordsFolder} has no fault record, so this gate checks nothing. Repair: add one with bun run planted-fault:add, or remove the fault-replay gate.\n`,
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
