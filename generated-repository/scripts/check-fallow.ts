import { constants } from "node:os";

const check = "quality:fallow";
const passLine = `${check}: no new Fallow issues. Run bun run ${check} for the full report.\n`;
const maxReportBytes = 64 * 1024 * 1024;
const forwardedSignals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

type Env = Readonly<Record<string, string | undefined>>;

type FallowRun = {
  readonly report: Uint8Array;
  readonly truncated: boolean;
  readonly code: number;
};

async function readReport(
  stream: ReadableStream<Uint8Array>,
): Promise<{ readonly report: Uint8Array; readonly truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let truncated = false;
  for await (const chunk of stream) {
    const room = maxReportBytes - kept;
    if (chunk.byteLength > room) truncated = true;
    if (room > 0) {
      const part = chunk.byteLength <= room ? chunk : chunk.subarray(0, room);
      chunks.push(part);
      kept += part.byteLength;
    }
  }
  return { report: Buffer.concat(chunks), truncated };
}

function exitCodeOf(
  code: number | null,
  signal: NodeJS.Signals | number | null,
): number {
  if (typeof signal === "number") return 128 + signal;
  if (signal !== null) return 128 + constants.signals[signal];
  return code ?? 1;
}

async function runFallow(
  root: string,
  args: readonly string[],
  env: Env,
): Promise<FallowRun> {
  const child = Bun.spawn(
    [process.execPath, "run", "--silent", check, ...args],
    {
      cwd: root,
      env: { ...env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const listeners = forwardedSignals.map((signal) => {
    const listener = (): void => child.kill(signal);
    process.on(signal, listener);
    return [signal, listener] as const;
  });
  try {
    const { report, truncated } = await readReport(child.stdout);
    await child.exited;
    return {
      report,
      truncated,
      code: exitCodeOf(child.exitCode, child.signalCode),
    };
  } finally {
    for (const [signal, listener] of listeners) process.off(signal, listener);
  }
}

if (import.meta.main) {
  const run = await runFallow(
    process.cwd(),
    process.argv.slice(2),
    process.env,
  );
  if (run.code === 0) {
    await Bun.write(Bun.stdout, passLine);
  } else {
    await Bun.write(Bun.stdout, run.report);
    if (run.truncated)
      await Bun.write(
        Bun.stderr,
        `${check}: the report passed ${maxReportBytes} bytes and was cut. Repair: run bun run ${check} for the whole report.\n`,
      );
  }
  process.exitCode = run.code;
}
