import { expect, test } from "bun:test";
import {
  type ChildProcess,
  type SpawnChild,
  startChild,
  streamErrorMessage,
} from "../../../scripts/process-runner.ts";
import { boundedWait } from "../../support/bounded-wait.ts";

const encoder = new TextEncoder();

type FakeStreamController = {
  readonly stream: ReadableStream<Uint8Array>;
  readonly push: (chunk: string | Uint8Array) => void;
  readonly close: () => void;
  readonly error: (reason: unknown) => void;
};

function createFakeStream(): FakeStreamController {
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
    },
  });
  return {
    stream,
    push(chunk) {
      const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk;
      streamController?.enqueue(bytes);
    },
    close() {
      streamController?.close();
    },
    error(reason) {
      streamController?.error(reason);
    },
  };
}

type FakeChildControl = {
  readonly stdout: FakeStreamController;
  readonly stderr: FakeStreamController;
  readonly exit: (
    code: number,
    signalCode?: NodeJS.Signals | number | null,
  ) => void;
  readonly spawn: SpawnChild;
};

function createFakeChild(
  onKill?: (
    signal: NodeJS.Signals | number | undefined,
    control: {
      readonly stdout: FakeStreamController;
      readonly stderr: FakeStreamController;
      readonly exit: (
        code: number,
        signalCode?: NodeJS.Signals | number | null,
      ) => void;
    },
  ) => void,
): FakeChildControl {
  const stdout = createFakeStream();
  const stderr = createFakeStream();
  let resolveExit: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve;
  });
  let currentSignal: NodeJS.Signals | number | null = null;
  const exit = (
    code: number,
    signalCode: NodeJS.Signals | number | null = null,
  ) => {
    currentSignal = signalCode;
    resolveExit(code);
  };
  const child: ChildProcess = {
    pid: 999_999,
    stdout: stdout.stream,
    stderr: stderr.stream,
    exited,
    get signalCode() {
      return currentSignal;
    },
    kill(signal) {
      onKill?.(signal, { stdout, stderr, exit });
    },
  };
  return {
    stdout,
    stderr,
    exit,
    spawn: () => child,
  };
}

function nextSeed(seed: number): number {
  return (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
}

test("a fake child whose stdout stream errors mid-read gives the stream-error outcome with the partial text", async () => {
  const fake = createFakeChild();
  const failure = new Error("broken stdout pipe");
  const child = startChild(["fake"], {
    ownGroup: false,
    spawn: fake.spawn,
  });

  fake.stdout.push("first line\n");
  await Promise.resolve();
  fake.stdout.push("partial ");
  await Promise.resolve();
  fake.stderr.push("diag\n");
  await Promise.resolve();
  fake.stdout.error(failure);
  fake.stderr.close();
  fake.exit(0);

  expect(await child.finished).toEqual({
    kind: "stream-error",
    stream: "stdout",
    error: failure,
    stdout: "first line\npartial ",
    stderr: "diag\n",
  });
});

test("a fake child whose stderr stream errors mid-read gives the stream-error outcome with the partial text", async () => {
  const fake = createFakeChild();
  const failure = new Error("broken stderr pipe");
  const child = startChild(["fake"], {
    ownGroup: false,
    spawn: fake.spawn,
  });

  fake.stdout.push("out ok\n");
  fake.stderr.push("err part ");
  await Promise.resolve();
  fake.stdout.close();
  fake.stderr.error(failure);
  fake.exit(1);

  expect(await child.finished).toEqual({
    kind: "stream-error",
    stream: "stderr",
    error: failure,
    stdout: "out ok\n",
    stderr: "err part ",
  });
});

test("streamErrorMessage names the stream, cause, and a shared Repair sentence", () => {
  expect(
    streamErrorMessage({
      kind: "stream-error",
      stream: "stdout",
      error: new Error("broken stdout pipe"),
      stdout: "",
      stderr: "",
    }),
  ).toBe(
    "failed while reading stdout: broken stdout pipe. Repair: rerun; if it repeats, check what holds or closes the child's pipes.",
  );
});

test("a child stopped by timeout waits for both streams to close so every line written before stop is kept", async () => {
  const fake = createFakeChild((signal, control) => {
    if (signal !== "SIGTERM") return;
    control.exit(143, "SIGTERM");
    setTimeout(() => {
      control.stdout.push("line 2 before close\n");
      control.stderr.push("err 2 before close\n");
      control.stdout.close();
      control.stderr.close();
    }, 20);
  });

  const child = startChild(["fake"], {
    ownGroup: false,
    limitMilliseconds: 20,
    graceMilliseconds: 500,
    streamCloseMilliseconds: 500,
    spawn: fake.spawn,
  });

  fake.stdout.push("line 1\n");
  fake.stderr.push("err 1\n");

  const result = await child.finished;
  expect(result).toEqual({
    kind: "exited",
    stdout: "line 1\nline 2 before close\n",
    stderr: "err 1\nerr 2 before close\n",
    exitCode: 143,
    signalCode: "SIGTERM",
    timedOut: true,
  });
});

test("a child stopped explicitly waits for both streams to close within the bound before taking their text", async () => {
  const fake = createFakeChild((signal, control) => {
    if (signal !== "SIGTERM") return;
    control.exit(143, "SIGTERM");
    setTimeout(() => {
      control.stdout.push("flushed after exit\n");
      control.stdout.close();
      control.stderr.close();
    }, 15);
  });

  const child = startChild(["fake"], {
    ownGroup: false,
    graceMilliseconds: 500,
    streamCloseMilliseconds: 500,
    spawn: fake.spawn,
  });

  fake.stdout.push("before stop\n");
  child.stop();

  const result = await child.finished;
  expect(result).toEqual({
    kind: "exited",
    stdout: "before stop\nflushed after exit\n",
    stderr: "",
    exitCode: 143,
    signalCode: "SIGTERM",
    timedOut: false,
  });
});

test("a stream that never closes after stop does not hang the runner past streamCloseMilliseconds", async () => {
  const fake = createFakeChild((signal, control) => {
    if (signal === "SIGTERM") control.exit(143, "SIGTERM");
  });

  const streamCloseMilliseconds = 40;
  const started = Date.now();
  const child = startChild(["fake"], {
    ownGroup: false,
    graceMilliseconds: 500,
    streamCloseMilliseconds,
    spawn: fake.spawn,
  });

  fake.stdout.push("still open\n");
  child.stop();

  const result = await child.finished;
  const elapsed = Date.now() - started;

  expect(result).toEqual({
    kind: "exited",
    stdout: "still open\n",
    stderr: "",
    exitCode: 143,
    signalCode: "SIGTERM",
    timedOut: false,
    incompleteStreams: true,
  });
  expect(elapsed).toBeGreaterThanOrEqual(streamCloseMilliseconds - 10);
  expect(elapsed).toBeLessThan(1_000);
});

async function verifyStreamErrorTrial(
  trial: number,
  targetStream: "stdout" | "stderr",
  firstSlice: Uint8Array,
  secondSlice: Uint8Array,
  expectedText: string,
): Promise<void> {
  const reason = new Error(`stream fault #${trial}`);
  const fake = createFakeChild();
  const child = startChild(["fake"], {
    ownGroup: false,
    spawn: fake.spawn,
  });
  const stream = targetStream === "stdout" ? fake.stdout : fake.stderr;
  const other = targetStream === "stdout" ? fake.stderr : fake.stdout;
  stream.push(firstSlice);
  await Promise.resolve();
  stream.push(secondSlice);
  await Promise.resolve();
  other.push("peer\n");
  await Promise.resolve();
  stream.error(reason);
  other.close();
  fake.exit(0);

  expect(await child.finished).toEqual({
    kind: "stream-error",
    stream: targetStream,
    error: reason,
    stdout: targetStream === "stdout" ? expectedText : "peer\n",
    stderr: targetStream === "stderr" ? expectedText : "peer\n",
  });
}

async function verifyTimeoutFlushTrial(
  firstSlice: Uint8Array,
  secondSlice: Uint8Array,
  expectedText: string,
): Promise<void> {
  const fake = createFakeChild((signal, control) => {
    if (signal !== "SIGTERM") return;
    control.exit(143, "SIGTERM");
    setTimeout(() => {
      control.stdout.push(secondSlice);
      control.stdout.close();
      control.stderr.close();
    }, 5);
  });
  const child = startChild(["fake"], {
    ownGroup: false,
    limitMilliseconds: 10,
    graceMilliseconds: 500,
    streamCloseMilliseconds: 500,
    spawn: fake.spawn,
  });
  fake.stdout.push(firstSlice);

  expect(await child.finished).toEqual({
    kind: "exited",
    stdout: expectedText,
    stderr: "",
    exitCode: 143,
    signalCode: "SIGTERM",
    timedOut: true,
  });
}

test("property: generated chunk sequences preserve exact partial text on stream errors and full text on timed-out closes", async () => {
  const alphabet = [
    "alpha\n",
    "beta-42\n",
    "caf\u00e9\n",
    "\u2603 snowman\n",
    "",
    "gamma\tline\n",
  ];
  let seed = 0x51a7_2026;

  for (let trial = 0; trial < 24; trial += 1) {
    seed = nextSeed(seed);
    const chunkCount = (seed % 5) + 1;
    const chunks: string[] = [];
    for (let index = 0; index < chunkCount; index += 1) {
      seed = nextSeed(seed);
      chunks.push(alphabet[seed % alphabet.length] ?? "");
    }
    const expectedText = chunks.join("");
    const rawBytes = encoder.encode(expectedText);
    const splitAt =
      rawBytes.length > 1 ? (seed % (rawBytes.length - 1)) + 1 : 0;
    const firstSlice = rawBytes.subarray(0, splitAt);
    const secondSlice = rawBytes.subarray(splitAt);
    const mode = trial % 3;

    if (mode === 0 || mode === 1) {
      await verifyStreamErrorTrial(
        trial,
        mode === 0 ? "stdout" : "stderr",
        firstSlice,
        secondSlice,
        expectedText,
      );
    } else {
      await verifyTimeoutFlushTrial(firstSlice, secondSlice, expectedText);
    }
  }
});

test("a real child stopped after its ready line keeps every line it writes before exiting on SIGTERM", async () => {
  let markReady = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  let seen = "";
  const decoder = new TextDecoder();
  const child = startChild(
    [
      "sh",
      "-c",
      "trap 'printf \"after term\\n\"; printf \"err after term\\n\" >&2; exit 0' TERM; printf 'err before term\\n' >&2; printf 'before term\\n'; sleep 30 & wait",
    ],
    {
      graceMilliseconds: 2_000,
      streamCloseMilliseconds: 1_000,
      spawn: (argv, options) => {
        const real = Bun.spawn([...argv], {
          env: { ...options.env },
          stdout: options.stdout,
          stderr: options.stderr,
          detached: options.detached,
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        });
        const observe = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            seen += decoder.decode(chunk, { stream: true });
            if (seen.includes("before term\n")) markReady();
            controller.enqueue(chunk);
          },
        });
        return {
          pid: real.pid,
          stdout: real.stdout.pipeThrough(observe),
          stderr: real.stderr,
          exited: real.exited,
          get signalCode() {
            return real.signalCode;
          },
          kill: (signal) => real.kill(signal),
        };
      },
    },
  );
  try {
    await boundedWait([ready, child.finished.then(() => undefined)], {
      limitMilliseconds: 5_000,
      what: "The child's before term line or its finish",
    });
    child.stop();
    const result = await child.finished;
    expect(result).toEqual({
      kind: "exited",
      stdout: "before term\nafter term\n",
      stderr: "err before term\nerr after term\n",
      exitCode: 0,
      signalCode: null,
      timedOut: false,
    });
  } finally {
    child.stop();
    await child.finished;
  }
}, 10_000);

test("a reader.read() error invokes onStop so the child is terminated", async () => {
  const signals: (NodeJS.Signals | number | undefined)[] = [];
  const fake = createFakeChild((signal, control) => {
    signals.push(signal);
    control.exit(143, "SIGTERM");
  });
  const failure = new Error("read failure");
  const child = startChild(["fake"], {
    ownGroup: false,
    spawn: fake.spawn,
  });
  fake.stdout.error(failure);
  fake.stderr.close();
  const result = await child.finished;
  expect({ result, signals }).toEqual({
    result: {
      kind: "stream-error",
      stream: "stdout",
      error: failure,
      stdout: "",
      stderr: "",
    },
    signals: ["SIGTERM"],
  });
});

test("onOutput does not fire on chunks that exceed outputLimitBytes", async () => {
  const seen: number[] = [];
  const fake = createFakeChild((_signal, control) => {
    control.exit(143, "SIGTERM");
    control.stdout.close();
    control.stderr.close();
  });
  const child = startChild(["fake"], {
    ownGroup: false,
    outputLimitBytes: 5,
    onOutput: (_stream, chunk) => {
      seen.push(chunk.byteLength);
    },
    spawn: fake.spawn,
  });
  fake.stdout.push("1234");
  fake.stdout.push("5678");
  const result = await child.finished;
  expect({ kind: result.kind, seen }).toEqual({
    kind: "stream-error",
    seen: [4],
  });
});
