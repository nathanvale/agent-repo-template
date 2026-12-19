import { AsyncLocalStorage } from "node:async_hooks";
import {
  type RefusalDocsUrl,
  type RefusalLine,
  refusalLine,
} from "./refusal-entry.ts";

const gitLimitMilliseconds = 10_000;

export type BoundedGitRun =
  | {
      readonly kind: "exited";
      readonly exitCode: number;
      readonly stdout: Buffer;
      readonly stderr: Buffer;
    }
  | { readonly kind: "timed-out"; readonly limitMilliseconds: number }
  | {
      readonly kind: "stopped";
      readonly signal: string;
      readonly limitMilliseconds: number;
    };

export type BoundedGitOptions = {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdin?: Uint8Array | undefined;
  readonly defaultLimitMilliseconds?: number;
};

const limitScope = new AsyncLocalStorage<number>();

export function withGitLimit<T>(limitMilliseconds: number, run: () => T): T {
  if (!Number.isSafeInteger(limitMilliseconds) || limitMilliseconds < 1)
    throw new RangeError(
      `withGitLimit needs a whole number of milliseconds of at least 1, not ${String(limitMilliseconds)}.`,
    );
  return limitScope.run(limitMilliseconds, run);
}

function currentGitLimit(defaultLimit = gitLimitMilliseconds): number {
  return limitScope.getStore() ?? defaultLimit;
}

export function boundedGit(
  root: string,
  args: readonly string[],
  options: BoundedGitOptions,
): BoundedGitRun {
  const limitMilliseconds = currentGitLimit(options.defaultLimitMilliseconds);
  const run = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...options.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
    stdin: options.stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: limitMilliseconds,
    killSignal: "SIGKILL",
  });
  if (run.exitedDueToTimeout === true)
    return { kind: "timed-out", limitMilliseconds };
  if (run.signalCode !== null && run.signalCode !== undefined)
    return {
      kind: "stopped",
      signal: String(run.signalCode),
      limitMilliseconds,
    };
  return {
    kind: "exited",
    exitCode: run.exitCode,
    stdout: run.stdout,
    stderr: run.stderr,
  };
}

export function unfinishedGitMessage(
  run: Exclude<BoundedGitRun, { readonly kind: "exited" }>,
  where: { readonly root: string; readonly args: readonly string[] },
  rerun: string,
  docs: RefusalDocsUrl,
): RefusalLine {
  const command = `git ${where.args.join(" ")}`;
  if (run.kind === "timed-out")
    return refusalLine({
      cause: `${command} did not exit within its ${run.limitMilliseconds} ms limit, so it was stopped`,
      repair: `find what holds git in ${where.root} (a stale index.lock, a hung hook or a stalled disk), then run ${rerun} again. Done when ${command} exits 0 there.`,
      docs,
    });
  return refusalLine({
    cause: `${command} was stopped by ${run.signal} before it exited, inside its ${run.limitMilliseconds} ms limit, so something outside the check stopped it`,
    repair: `if a test or run time limit stopped it, give that limit more than ${run.limitMilliseconds} ms; otherwise find what killed git, then run ${rerun} again.`,
    docs,
  });
}
