type Env = Readonly<Record<string, string | undefined>>;

export type ProcessResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
};

type Milliseconds = number & { readonly __brand: "Milliseconds" };

function isMilliseconds(value: number): value is Milliseconds {
  return Number.isSafeInteger(value) && value > 0;
}

function milliseconds(value: number): Milliseconds {
  if (!isMilliseconds(value))
    throw new RangeError(
      `Expected positive integer milliseconds, got ${value}`,
    );
  return value;
}

const fallowTimeoutMilliseconds = milliseconds(60_000);
const fallowGraceMilliseconds = milliseconds(2_000);
const fallowTimeoutEnv = "FALLOW_GATE_TIMEOUT_MS";
const maxOutputBytes = 16 * 1024 * 1024;
const groupGone = new Set<unknown>(["ESRCH", "EPERM"]);

function parseFallowLimit(
  env: Env,
  makeFailure: (reason: string, repair: string) => Error,
): Milliseconds {
  const raw = env[fallowTimeoutEnv];
  if (raw === undefined || raw === "") return fallowTimeoutMilliseconds;
  const parsed = Number(raw);
  if (!isMilliseconds(parsed))
    throw makeFailure(
      `${fallowTimeoutEnv} must be a positive integer in milliseconds, got "${raw}".`,
      `set ${fallowTimeoutEnv} to a positive integer or unset it, then run the check again.`,
    );
  return parsed;
}

function signalProcessGroup(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!groupGone.has(Reflect.get(Object(error), "code"))) throw error;
  }
}

function collectOutput(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const closed = (async () => {
    for await (const chunk of stream) {
      if (bytes < maxOutputBytes) {
        const room = maxOutputBytes - bytes;
        chunks.push(chunk.byteLength <= room ? chunk : chunk.subarray(0, room));
      }
      bytes += chunk.byteLength;
    }
  })().catch(() => {});
  return {
    closed,
    text: () => new TextDecoder().decode(Buffer.concat(chunks)),
  };
}

export async function runFallowProcess(
  fallow: string,
  tree: string,
  args: readonly string[],
  env: Env,
  makeFailure: (reason: string, repair: string) => Error,
): Promise<ProcessResult> {
  const limitMs = parseFallowLimit(env, makeFailure);
  const graceMs = Math.min(fallowGraceMilliseconds, limitMs);
  const child = Bun.spawn([fallow, "audit", ...args], {
    cwd: tree,
    env: { ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  let timedOut = false;
  let escalation: ReturnType<typeof setTimeout> | undefined;
  let markStopped = () => {};
  const stopRequested = new Promise<void>((resolveStop) => {
    markStopped = resolveStop;
  });
  const limitTimer = setTimeout(() => {
    timedOut = true;
    markStopped();
    signalProcessGroup(child.pid, "SIGTERM");
    escalation = setTimeout(
      () => signalProcessGroup(child.pid, "SIGKILL"),
      graceMs,
    );
  }, limitMs);
  const out = collectOutput(child.stdout);
  const err = collectOutput(child.stderr);
  try {
    await Promise.race([
      Promise.all([out.closed, err.closed, child.exited]),
      stopRequested.then(() => child.exited),
    ]);
    if (timedOut) {
      signalProcessGroup(child.pid, "SIGKILL");
      throw makeFailure(
        `fallow audit did not finish within ${limitMs} ms.`,
        "run fallow audit by hand to see where it waits, then run the check again.",
      );
    }
    const exitCode = await child.exited;
    if (child.signalCode !== null)
      throw makeFailure(
        `fallow audit stopped on signal ${child.signalCode}.`,
        "run fallow audit by hand, then run the check again.",
      );
    return { stdout: out.text(), stderr: err.text(), code: exitCode };
  } finally {
    clearTimeout(limitTimer);
    clearTimeout(escalation);
  }
}
