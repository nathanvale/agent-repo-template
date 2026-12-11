import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import {
  runWithOwnTools,
  startChild,
  streamErrorMessage,
} from "../../scripts/process-runner.ts";
import { faultResultStoreVariable } from "../../scripts/test-run.ts";
import {
  type FaultResultStore,
  openFaultResultStore,
  type FaultResult,
} from "./fault-result-store.ts";
import { commitWorkingTreeInScratchIndex, sourceAt } from "./git.ts";
import {
  patchTextAt,
  place,
  quoted,
  replantRepair,
  sourceIn,
} from "./patch.ts";
import {
  type Fault,
  faultRecordsFolder,
  readRecordsOrThrow,
} from "./records.ts";
import { judged, testRun, type Verdict } from "./verdict.ts";

export { type Fault } from "./records.ts";

const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
const active: { stop?: () => void; stoppedBy?: (typeof signals)[number] } = {};
const stepLimitVariable = "FAULT_REPLAY_STEP_SECONDS";
const defaultStepLimitSeconds = 300;
const isolated = { [faultResultStoreVariable]: "off" } as const;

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
  const outcome =
    argv[0] === "git"
      ? await (async () => {
          const child = startChild(argv, {
            cwd,
            env: { ...gitEnvironment(process.env), ...isolated },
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
          overrides: isolated,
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
  const patch = patchTextAt(sourceAt(root, commit), root, fault);
  const folder = mkdtempSync(join(tmpdir(), "fault-replay-"));
  const dir = join(folder, "tree");
  const inTree = (argv: readonly string[], without?: readonly string[]) =>
    step(fault.id, dir, argv, limitMilliseconds, without);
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

export type ReplayVerdict = {
  readonly id: string;
  readonly kind: Verdict["kind"];
};

// Interface: a remembered fault reports the Verdict KILLED an earlier replay of
// the same Fault key gave, with that replay's time and the key's first 12 digits.
export type FaultResultVerdict = {
  readonly id: string;
  readonly kind: "KILLED";
  readonly remembered: true;
  readonly time: string;
  readonly key: string;
};

export type Report = { readonly kind: Verdict["kind"]; readonly text: string };

export function replayOutput(
  reports: readonly Report[],
  trailing: readonly string[],
): string {
  const kills = reports.flatMap(({ kind, text }) =>
    kind === "KILLED" ? [text] : [],
  );
  const failed = reports.flatMap(({ kind, text }) => {
    if (kind === "KILLED") return [];
    const cut = text.indexOf("\n") + 1;
    return [{ headline: text.slice(0, cut), detail: text.slice(cut) }];
  });
  if (failed.length === 0) return [...kills, ...trailing].join("");
  return [
    ...failed.map(({ headline }) => headline),
    ...trailing,
    ...kills,
    ...failed.map(({ detail }) => detail),
  ].join("");
}

function rememberedLine(count: number): string {
  return `${count} planted faults remembered KILLED in the Fault result store, so they were not replayed. Run bun run fault-replay --fresh to replay them.\n`;
}

function recall(
  store: FaultResultStore,
  chosen: readonly Fault[],
): readonly (FaultResult & { readonly fault: Fault })[] {
  return chosen.flatMap((fault) => {
    const found = store.remembered(fault);
    return found === undefined ? [] : [{ ...found, fault }];
  });
}

export type ReplayOutcome =
  | { readonly kind: "unknown"; readonly unknown: readonly string[] }
  | { readonly kind: "empty" }
  | {
      readonly kind: "done";
      readonly passed: boolean;
      readonly killed: number;
      readonly total: number;
      readonly remembered: number;
      readonly verdicts: readonly (ReplayVerdict | FaultResultVerdict)[];
      readonly output: string;
      readonly message: string;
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
  { fresh = false }: { readonly fresh?: boolean } = {},
): Promise<ReplayOutcome> {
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
  const store = openFaultResultStore({ root, commit, environment: env, fresh });
  const recalled = recall(store, chosen);
  const replaying = chosen.filter(
    (fault) => !recalled.some((each) => each.fault.id === fault.id),
  );
  const started = performance.now();
  let killed = 0;
  const chunks: string[] = [];
  const reports: Report[] = [];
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
    for (const fault of replaying) {
      const begun = performance.now();
      const verdict = await replay(root, fault, commit, limitMilliseconds);
      haltIfStopped(fault.id);
      store.record(fault, verdict);
      const text = formatReport(
        fault,
        verdict,
        (performance.now() - begun) / 1000,
        limitMilliseconds,
      );
      chunks.push(text);
      reports.push({ kind: verdict.kind, text });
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
  const verdictsById = new Map<string, ReplayVerdict | FaultResultVerdict>([
    ...verdicts.map((verdict) => [verdict.id, verdict] as const),
    ...recalled.map(
      ({ fault, time, key }) =>
        [
          fault.id,
          {
            id: fault.id,
            kind: "KILLED",
            remembered: true,
            time,
            key: key.slice(0, 12),
          },
        ] as const,
    ),
  ]);
  const seconds = (performance.now() - started) / 1000;
  if (recalled.length > 0) chunks.push(rememberedLine(recalled.length));
  if (replaying.length > 0)
    chunks.push(
      `${killed} of ${replaying.length} planted faults KILLED in ${seconds.toFixed(1)} s, ${(seconds / replaying.length).toFixed(1)} s per fault, with Bun ${Bun.version}.\n`,
    );
  chunks.push(...store.notes().map((note) => `${note}\n`));
  return {
    kind: "done",
    passed: killed + recalled.length === chosen.length,
    killed: killed + recalled.length,
    total: chosen.length,
    remembered: recalled.length,
    verdicts: chosen.flatMap((fault) => verdictsById.get(fault.id) ?? []),
    output: chunks.join(""),
    message: replayOutput(reports, chunks.slice(reports.length)),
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
