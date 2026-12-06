import { expect, test } from "bun:test";
import {
  type ChildProcess,
  type SpawnChild,
  startChild,
} from "../../../scripts/process-runner.ts";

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
