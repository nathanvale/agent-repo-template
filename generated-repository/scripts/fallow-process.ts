export type Env = Readonly<Record<string, string | undefined>>;

const repositoryLocation = new Set(
  "GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR GIT_PREFIX GIT_SUPER_PREFIX GIT_QUARANTINE_PATH".split(
    " ",
  ),
);

export function withoutRepositoryLocation(
  env: Env,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !repositoryLocation.has(name)),
  );
}

type ProcessResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
};

type Milliseconds = number & { readonly __brand: "Milliseconds" };
const maxMilliseconds = 2_147_483_647;

function isMilliseconds(value: number): value is Milliseconds {
  return Number.isSafeInteger(value) && value > 0 && value <= maxMilliseconds;
}

function milliseconds(value: number): Milliseconds {
  if (!isMilliseconds(value))
    throw new RangeError(
      `Expected positive integer milliseconds up to ${maxMilliseconds}, got ${value}`,
    );
  return value;
}

// Platform: Fallow audit measured 2026-12-06 on Linux aarch64 14-core container: template cold max 1240 ms (5 runs), generated cold max 218 ms (5 runs); ~48x margin for slow hosted runners and larger repos.
const fallowTimeoutMilliseconds = milliseconds(60_000);
const fallowGraceMilliseconds = milliseconds(2_000);
const fallowTimeoutEnv = "FALLOW_GATE_TIMEOUT_MS";
const defaultMaxOutputBytes = 16 * 1024 * 1024;

type TerminationSignal = "SIGHUP" | "SIGINT" | "SIGTERM";
const terminationSignals: readonly TerminationSignal[] = [
  "SIGHUP",
  "SIGINT",
  "SIGTERM",
];
const signalExitCodes = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143,
} as const satisfies Record<TerminationSignal, number>;

type StopReason =
  | { readonly kind: "none" }
  | { readonly kind: "timeout" }
  | { readonly kind: "signal"; readonly signal: TerminationSignal };

export type FallowProcessOptions = {
  readonly maxOutputBytes?: number;
  readonly killProcess?: (
    pid: number,
    signal: "SIGTERM" | "SIGKILL" | 0,
  ) => void;
};

function parseFallowLimit(
  env: Env,
  makeFailure: (reason: string, repair: string) => Error,
): Milliseconds {
  const raw = env[fallowTimeoutEnv];
  if (raw === undefined || raw === "") return fallowTimeoutMilliseconds;
  const parsed = Number(raw);
  if (!isMilliseconds(parsed))
    throw makeFailure(
      `${fallowTimeoutEnv} must be a positive integer in milliseconds up to ${maxMilliseconds}, got "${raw}".`,
      `set ${fallowTimeoutEnv} to a positive integer up to ${maxMilliseconds} or unset it, then run the check again.`,
    );
  return parsed;
}

function errorCodeOf(error: unknown): unknown {
  return Reflect.get(Object(error), "code");
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isProcessAlive(
  pid: number,
  killProcess: (pid: number, signal: "SIGTERM" | "SIGKILL" | 0) => void,
): boolean {
  try {
    killProcess(pid, 0);
    return true;
  } catch (error) {
    return errorCodeOf(error) !== "ESRCH";
  }
}

function signalProcessGroup(
  pid: number,
  signal: "SIGTERM" | "SIGKILL",
  killProcess: (pid: number, signal: "SIGTERM" | "SIGKILL" | 0) => void,
  leaderExited: () => boolean,
): string | undefined {
  try {
    killProcess(-pid, signal);
    return undefined;
  } catch (error) {
    const code = errorCodeOf(error);
    if (code === "ESRCH") return undefined;
    if (
      code === "EPERM" &&
      (leaderExited() || !isProcessAlive(pid, killProcess))
    )
      return undefined;
    return `could not send ${signal} to fallow audit process group ${pid}: ${errorMessageOf(error)}.`;
  }
}

function utf8SequenceLength(lead: number): number {
  if ((lead & 0x80) === 0) return 1;
  if ((lead & 0xe0) === 0xc0) return 2;
  if ((lead & 0xf0) === 0xe0) return 3;
  if ((lead & 0xf8) === 0xf0) return 4;
  return 0;
}

function trimUtf8Boundary(bytes: Uint8Array): Uint8Array {
  const length = bytes.byteLength;
  if (length === 0) return bytes;
  let end = length;
  while (end > 0) {
    const byte = bytes[end - 1];
    if (byte === undefined || (byte & 0xc0) !== 0x80) break;
    end -= 1;
  }
  if (end === 0) return bytes.subarray(0, 0);
  const lead = bytes[end - 1];
  if (lead === undefined) return bytes.subarray(0, 0);
  const expected = utf8SequenceLength(lead);
  const available = length - (end - 1);
  if (expected === 0 || available < expected) return bytes.subarray(0, end - 1);
  return bytes;
}

type CollectedOutput = {
  readonly closed: Promise<void>;
  readonly cancel: () => Promise<void>;
  readonly isTruncated: () => boolean;
  readonly readError: () => unknown;
  readonly text: () => string;
};

function collectOutput(
  stream: ReadableStream<Uint8Array>,
  maxOutputBytes: number,
): CollectedOutput {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let truncated = false;
  let cancelled = false;
  let streamError: unknown;
  const reader = stream.getReader();
  const closed = (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const room = maxOutputBytes - kept;
        if (value.byteLength > room) truncated = true;
        if (room > 0) {
          const part =
            value.byteLength <= room ? value : value.subarray(0, room);
          chunks.push(part);
          kept += part.byteLength;
        }
      }
    } catch (error) {
      if (!cancelled) streamError = error;
    } finally {
      reader.releaseLock();
    }
  })();
  return {
    closed,
    cancel: async () => {
      cancelled = true;
      try {
        await reader.cancel();
      } catch {
        return;
      }
      await closed;
    },
    isTruncated: () => truncated,
    readError: () => streamError,
    text: () => {
      const combined = Buffer.concat(chunks);
      return new TextDecoder().decode(
        truncated ? trimUtf8Boundary(combined) : combined,
      );
    },
  };
}

export async function runFallowProcess(
  fallow: string,
  tree: string,
  args: readonly string[],
  env: Env,
  makeFailure: (reason: string, repair: string) => Error,
  options: FallowProcessOptions = {},
): Promise<ProcessResult> {
  const limitMs = parseFallowLimit(env, makeFailure);
  const maxOutputBytes = options.maxOutputBytes ?? defaultMaxOutputBytes;
  const killProcess =
    options.killProcess ??
    ((pid: number, signal: "SIGTERM" | "SIGKILL" | 0) => {
      process.kill(pid, signal);
    });
  const graceMs = Math.min(fallowGraceMilliseconds, limitMs);
  const stopState: { current: StopReason } = { current: { kind: "none" } };
  let groupLeader: number | undefined;
  let leaderExited = () => false;
  let killFailure: string | undefined;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  let limitTimer: ReturnType<typeof setTimeout> | undefined;
  let markStopped = () => {};
  const stopRequested = new Promise<void>((resolveStop) => {
    markStopped = resolveStop;
  });
  let markKillFailed = () => {};
  const killFailed = new Promise<void>((resolveKillFailed) => {
    markKillFailed = resolveKillFailed;
  });
  function signalFallow(signal: "SIGTERM" | "SIGKILL"): void {
    if (groupLeader === undefined) return;
    const failureMessage = signalProcessGroup(
      groupLeader,
      signal,
      killProcess,
      leaderExited,
    );
    if (failureMessage !== undefined && killFailure === undefined) {
      killFailure = failureMessage;
      markKillFailed();
    }
  }
  function stopChildGroup(
    reason: Exclude<StopReason, { readonly kind: "none" }>,
  ): void {
    if (stopState.current.kind !== "none") return;
    stopState.current = reason;
    markStopped();
    signalFallow("SIGTERM");
    escalation = setTimeout(() => signalFallow("SIGKILL"), graceMs);
  }
  const signalListeners = terminationSignals.map((signal) => {
    const listener = (): void => stopChildGroup({ kind: "signal", signal });
    process.on(signal, listener);
    return [signal, listener] as const;
  });
  let out: CollectedOutput | undefined;
  let err: CollectedOutput | undefined;
  try {
    const child = Bun.spawn([fallow, "audit", ...args], {
      cwd: tree,
      env: { ...env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
    groupLeader = child.pid;
    leaderExited = () => child.exitCode !== null || child.signalCode !== null;
    limitTimer = setTimeout(() => stopChildGroup({ kind: "timeout" }), limitMs);
    out = collectOutput(child.stdout, maxOutputBytes);
    err = collectOutput(child.stderr, maxOutputBytes);
    await Promise.race([
      Promise.all([out.closed, err.closed, child.exited]),
      stopRequested.then(() => Promise.race([child.exited, killFailed])),
    ]);
    const reason = stopState.current;
    switch (reason.kind) {
      case "timeout":
        if (killFailure === undefined) signalFallow("SIGKILL");
        await Promise.all([out.cancel(), err.cancel()]);
        if (killFailure !== undefined)
          throw makeFailure(
            killFailure,
            "stop the lingering fallow audit process by hand, then run the check again.",
          );
        throw makeFailure(
          `fallow audit did not finish within ${limitMs} ms.`,
          "run fallow audit by hand to see where it waits, then run the check again.",
        );
      case "signal":
        if (killFailure === undefined) signalFallow("SIGKILL");
        await Promise.all([out.cancel(), err.cancel()]);
        if (killFailure !== undefined)
          throw makeFailure(
            killFailure,
            "stop the lingering fallow audit process by hand, then run the check again.",
          );
        return {
          stdout: "",
          stderr: "",
          code: signalExitCodes[reason.signal],
        };
      case "none":
        break;
      default: {
        const unhandled: never = reason;
        throw new Error(`Unexpected stop reason: ${String(unhandled)}`);
      }
    }
    const exitCode = await child.exited;
    if (child.signalCode !== null)
      throw makeFailure(
        `fallow audit stopped on signal ${child.signalCode}.`,
        "run fallow audit by hand, then run the check again.",
      );
    if (out.readError() !== undefined)
      throw makeFailure(
        `could not read fallow audit standard output: ${errorMessageOf(out.readError())}.`,
        "run fallow audit by hand, then run the check again.",
      );
    if (err.readError() !== undefined)
      throw makeFailure(
        `could not read fallow audit standard error: ${errorMessageOf(err.readError())}.`,
        "run fallow audit by hand, then run the check again.",
      );
    if (out.isTruncated())
      throw makeFailure(
        `fallow audit standard output passed ${maxOutputBytes} bytes and was cut.`,
        "run fallow audit by hand for the whole report, then run the check again.",
      );
    if (err.isTruncated())
      throw makeFailure(
        `fallow audit standard error passed ${maxOutputBytes} bytes and was cut.`,
        "run fallow audit by hand for the whole report, then run the check again.",
      );
    return { stdout: out.text(), stderr: err.text(), code: exitCode };
  } finally {
    clearTimeout(limitTimer);
    clearTimeout(escalation);
    for (const [signal, listener] of signalListeners)
      process.off(signal, listener);
  }
}
