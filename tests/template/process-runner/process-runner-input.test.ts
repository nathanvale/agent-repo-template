import { expect, test } from "bun:test";
import {
  runChildAndWait,
  startChild,
  startChildSession,
} from "../../../scripts/process-runner.ts";
import { boundedWait } from "../../support/bounded-wait.ts";
import { groupAnswerWithin, groupGoneAnswers } from "../../support/process.ts";

const encoder = new TextEncoder();
const bun = process.execPath;
const waitLimit = 10_000;
const echoInput =
  "process.stdin.pipe(process.stdout); process.stdin.on('end', () => process.stderr.write('ended'));";
const pausedChild = `process.stderr.write("ready\\n");
let seen = "";
process.stdin.on("data", (chunk) => { seen += chunk; });
process.stdin.on("end", () => process.stdout.write("after " + seen));`;

const syncLimit = waitLimit + 5_000;

test(
  "PI.a startChild passes input bytes to the child's standard input and closes it",
  async () => {
    const child = startChild([bun, "-e", echoInput], {
      input: encoder.encode("hello\n"),
      limitMilliseconds: waitLimit,
    });
    expect(await child.finished).toEqual({
      kind: "exited",
      stdout: "hello\n",
      stderr: "ended",
      exitCode: 0,
      signalCode: null,
      timedOut: false,
    });
  },
  waitLimit + 5_000,
);

test(
  "PI.b startChild takes an input stream the caller writes after an output barrier it watches",
  async () => {
    const input = new TransformStream<Uint8Array, Uint8Array>();
    const ready = Promise.withResolvers<string>();
    const seen: string[] = [];
    const child = startChild([bun, "-e", pausedChild], {
      input: input.readable,
      limitMilliseconds: waitLimit,
      onOutput: (stream, chunk) => {
        seen.push(`${stream}:${new TextDecoder().decode(chunk)}`);
        if (stream === "stderr") ready.resolve(seen.join(""));
      },
    });
    expect(
      await boundedWait([ready.promise], {
        limitMilliseconds: waitLimit,
        what: "The child's ready line on standard error",
      }),
    ).toBe("stderr:ready\n");
    const writer = input.writable.getWriter();
    await writer.write(encoder.encode("go\n"));
    await writer.close();
    expect(await child.finished).toEqual({
      kind: "exited",
      stdout: "after go\n",
      stderr: "ready\n",
      exitCode: 0,
      signalCode: null,
      timedOut: false,
    });
  },
  waitLimit + 5_000,
);

test(
  "PI.c startChild stops a child that writes past outputLimitBytes and reports the stream, keeping no more than the limit",
  async () => {
    const child = startChild(
      [
        bun,
        "-e",
        "process.stdout.write('x'.repeat(4096)); setInterval(() => {}, 1000);",
      ],
      { outputLimitBytes: 100, limitMilliseconds: waitLimit },
    );
    const finished = await child.finished;
    expect(finished.kind === "stream-error" && finished.stream).toBe("stdout");
    expect(finished.stdout.length).toBeLessThanOrEqual(100);
    expect(
      finished.kind === "stream-error" && String(finished.error),
    ).toContain("passed the 100-byte output limit, so the child was stopped");
  },
  waitLimit + 5_000,
);

test(
  "PI.d runChildAndWait passes input bytes, captures both streams and the exit code",
  () => {
    expect(
      runChildAndWait([bun, "-e", `${echoInput} process.exitCode = 3;`], {
        input: encoder.encode("bytes in"),
        limitMilliseconds: waitLimit,
        outputLimitBytes: 1_000,
      }),
    ).toEqual({
      kind: "exited",
      stdout: "bytes in",
      stderr: "ended",
      exitCode: 3,
      signalCode: null,
      timedOut: false,
    });
  },
  syncLimit,
);

test(
  "PI.e runChildAndWait stops a child at its time limit and reports it timed out",
  () => {
    expect(
      runChildAndWait([bun, "-e", "setTimeout(() => {}, 3_000);"], {
        limitMilliseconds: 200,
        outputLimitBytes: 1_000,
      }),
    ).toEqual({
      kind: "exited",
      stdout: "",
      stderr: "",
      exitCode: 137,
      signalCode: "SIGKILL",
      timedOut: true,
    });
  },
  syncLimit,
);

test(
  "PI.f runChildAndWait reports the stream that passed outputLimitBytes and keeps no more than the limit of each",
  () => {
    const overflow = (stream: "stdout" | "stderr") => {
      const finished = runChildAndWait(
        [bun, "-e", `process.${stream}.write('y'.repeat(4096));`],
        { limitMilliseconds: waitLimit, outputLimitBytes: 100 },
      );
      return finished.kind === "stream-error"
        ? { ...finished, error: String(finished.error) }
        : finished;
    };
    const error =
      "Error: it passed the 100-byte output limit, so the child was stopped. Repair: make the child write less, or raise outputLimitBytes";
    expect([overflow("stdout"), overflow("stderr")]).toEqual([
      {
        kind: "stream-error",
        stream: "stdout",
        error,
        stdout: "y".repeat(100),
        stderr: "",
      },
      {
        kind: "stream-error",
        stream: "stderr",
        error,
        stdout: "",
        stderr: "y".repeat(100),
      },
    ]);
  },
  syncLimit,
);

test(
  "PI.g runChildAndWait runs the child in its own process group and stops the whole group when it returns",
  async () => {
    const finished = runChildAndWait(
      [
        bun,
        "-e",
        "const c = Bun.spawn(['sleep', '30'], { stdout: 'ignore', stderr: 'ignore' }); c.unref(); const g = Bun.spawnSync(['ps', '-o', 'pgid=', '-p', String(c.pid)]); process.stdout.write(process.pid + ' ' + g.stdout.toString().trim());",
      ],
      { limitMilliseconds: waitLimit, outputLimitBytes: 1_000 },
    );
    const [pid, grandchildGroup] = finished.stdout.split(" ");
    expect({ kind: finished.kind, grandchildGroup }).toEqual({
      kind: "exited",
      grandchildGroup: pid,
    });
    expect(groupGoneAnswers).toContain(
      await groupAnswerWithin(Number(pid), waitLimit),
    );
  },
  syncLimit + waitLimit,
);

test(
  "PI.h startChild stops a child whose onOutput watcher throws, reports that error and still settles",
  async () => {
    const child = startChild(
      [
        bun,
        "-e",
        "process.stdout.write('x'); setInterval(() => process.stdout.write('x'.repeat(65536)), 1);",
      ],
      {
        onOutput: () => {
          throw new Error("watcher broke");
        },
      },
    );
    const finished = await boundedWait([child.finished], {
      limitMilliseconds: waitLimit,
      what: "startChild stopping a child after its onOutput watcher threw",
    }).finally(child.stop);
    expect({
      kind: finished.kind,
      stream: finished.kind === "stream-error" ? finished.stream : undefined,
      error:
        finished.kind === "stream-error" ? String(finished.error) : undefined,
    }).toEqual({
      kind: "stream-error",
      stream: "stdout",
      error: "Error: watcher broke",
    });
  },
  waitLimit + 5_000,
);

test(
  "PI.i startChild cancels its read of a stream that passed outputLimitBytes once the child is stopped, so a pipe held open elsewhere is let go",
  async () => {
    const cancelled = Promise.withResolvers<string>();
    const exited = Promise.withResolvers<number>();
    const stdout = new ReadableStream<Uint8Array>({
      start: (controller) =>
        controller.enqueue(encoder.encode("x".repeat(200))),
      cancel: () => cancelled.resolve("stdout read cancelled"),
    });
    const child = startChild(["held-open"], {
      ownGroup: false,
      outputLimitBytes: 100,
      streamCloseMilliseconds: 50,
      spawn: () => ({
        pid: 999_999,
        stdout,
        stderr: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
        exited: exited.promise,
        signalCode: "SIGTERM",
        kill: () => exited.resolve(143),
      }),
    });
    expect(
      await boundedWait([cancelled.promise], {
        limitMilliseconds: waitLimit,
        what: "startChild cancelling its read of stdout",
      }),
    ).toBe("stdout read cancelled");
    expect((await child.finished).kind).toBe("stream-error");
  },
  waitLimit + 5_000,
);

test("PI.j runChildAndWait refuses a time limit that would not bound the child", () => {
  expect(() =>
    runChildAndWait([bun, "-e", ""], {
      limitMilliseconds: 0,
      outputLimitBytes: 100,
    }),
  ).toThrow(
    "runChildAndWait was given limitMilliseconds 0. Repair: pass a whole number, 1 or more.",
  );
});

test(
  "PI.k runChildAndWait and startChild both report a child that writes past an output limit of 0",
  async () => {
    const argv = [bun, "-e", "process.stdout.write('hello');"];
    const shown = (
      finished: Awaited<ReturnType<typeof startChild>["finished"]>,
    ) =>
      finished.kind === "stream-error"
        ? { ...finished, error: String(finished.error) }
        : finished;
    const waited = runChildAndWait(argv, {
      limitMilliseconds: waitLimit,
      outputLimitBytes: 0,
    });
    const started = await startChild(argv, {
      limitMilliseconds: waitLimit,
      outputLimitBytes: 0,
    }).finished;
    const error =
      "Error: it passed the 0-byte output limit, so the child was stopped. Repair: make the child write less, or raise outputLimitBytes";
    const reported = {
      kind: "stream-error",
      stream: "stdout",
      error,
      stdout: "",
      stderr: "",
    } as const;
    expect([shown(waited), shown(started)]).toEqual([reported, reported]);
  },
  syncLimit,
);

test("PI.l startChild and runChildAndWait refuse an output limit that is not a whole number of bytes", () => {
  const refused = (outputLimitBytes: number) => {
    const refusals: string[] = [];
    for (const start of [
      () => startChild([bun, "-e", ""], { outputLimitBytes }),
      () =>
        runChildAndWait([bun, "-e", ""], {
          limitMilliseconds: waitLimit,
          outputLimitBytes,
        }),
    ])
      try {
        start();
      } catch (error) {
        refusals.push(String(error));
      }
    return refusals;
  };
  const refusal = (form: string, value: string) =>
    `RangeError: ${form} was given outputLimitBytes ${value}. Repair: pass a whole number, 0 or more.`;
  expect([refused(Infinity), refused(-1), refused(1.5)]).toEqual(
    ["Infinity", "-1", "1.5"].map((value) => [
      refusal("startChild", value),
      refusal("runChildAndWait", value),
    ]),
  );
});

test(
  "PI.m startChild sends no signal when stopped after its child has finished",
  async () => {
    const signals: string[] = [];
    const closed = () =>
      new ReadableStream<Uint8Array>({ start: (c) => c.close() });
    const child = startChild(["finished"], {
      ownGroup: false,
      spawn: () => ({
        pid: 999_999,
        stdout: closed(),
        stderr: closed(),
        exited: Promise.resolve(0),
        signalCode: null,
        kill: (signal) => {
          signals.push(String(signal));
        },
      }),
    });
    expect((await child.finished).kind).toBe("exited");
    child.stop();
    expect(signals).toEqual([]);
  },
  syncLimit,
);

const watcherError = new Error("async watcher broke");
// SAFETY: a caller can still hand startChild an async watcher by a cast, so
// the test makes one the same way to show its rejection is not lost.
const rejecting = (rejection: Promise<never>) =>
  (() => rejection) as () => void;
const shown = (finished: Awaited<ReturnType<typeof startChild>["finished"]>) =>
  finished.kind === "stream-error"
    ? { kind: finished.kind, stream: finished.stream, error: finished.error }
    : { kind: finished.kind };

test(
  "PI.n startChild stops a running child whose async onOutput watcher rejects, and reports that error",
  async () => {
    const rejection = Promise.reject(watcherError);
    rejection.catch(() => {});
    const child = startChild(
      [bun, "-e", "process.stdout.write('x'); setInterval(() => {}, 1000);"],
      { onOutput: rejecting(rejection) },
    );
    const finished = await boundedWait([child.finished], {
      limitMilliseconds: waitLimit,
      what: "startChild stopping a child after its async watcher rejected",
    }).finally(child.stop);
    expect(shown(finished)).toEqual({
      kind: "stream-error",
      stream: "stdout",
      error: watcherError,
    });
  },
  waitLimit + 5_000,
);

test(
  "runChildAndWait trims over-limit output on UTF-8 boundaries without emitting replacement characters",
  () => {
    const finished = runChildAndWait(
      [bun, "-e", "process.stdout.write('a\\u{1F600}b');"],
      { limitMilliseconds: waitLimit, outputLimitBytes: 3 },
    );
    expect(finished.kind).toBe("stream-error");
    expect(finished.stdout).toBe("a");
    expect(finished.stdout).not.toContain("\uFFFD");
  },
  syncLimit,
);

test(
  "startChildSession caps stderr via outputLimitBytes and stops the child when exceeded",
  async () => {
    const session = startChildSession(
      [
        bun,
        "-e",
        "process.stderr.write('e'.repeat(2048)); setInterval(() => {}, 1000);",
      ],
      { outputLimitBytes: 64, limitMilliseconds: waitLimit },
    );
    const finished = await boundedWait([session.finished], {
      limitMilliseconds: waitLimit,
      what: "startChildSession stopping on stderr overflow",
    }).finally(session.stop);
    expect(finished.kind === "stream-error" && finished.stream).toBe("stderr");
    expect(finished.stderr.length).toBeLessThanOrEqual(64);
  },
  waitLimit + 5_000,
);

test(
  "PI.o startChild reports an async onOutput watcher that rejects only after the child's output has closed",
  async () => {
    const late = Promise.withResolvers<never>();
    late.promise.catch(() => {});
    const child = startChild(["closes-first"], {
      ownGroup: false,
      onOutput: rejecting(late.promise),
      spawn: () => ({
        pid: 999_999,
        stdout: new ReadableStream<Uint8Array>({
          start: (controller) => controller.enqueue(encoder.encode("x")),
          pull: (controller) => {
            controller.close();
            setTimeout(() => late.reject(watcherError), 0);
          },
        }),
        stderr: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
        exited: Promise.resolve(0),
        signalCode: null,
        kill: () => {},
      }),
    });
    const finished = await boundedWait([child.finished], {
      limitMilliseconds: waitLimit,
      what: "startChild settling after its async watcher rejected late",
    });
    expect(shown(finished)).toEqual({
      kind: "stream-error",
      stream: "stdout",
      error: watcherError,
    });
  },
  waitLimit + 5_000,
);

test(
  "runChildAndWait trims over-limit output on UTF-8 boundaries without emitting replacement characters",
  () => {
    const finished = runChildAndWait(
      [bun, "-e", "process.stdout.write('a\\u{1F600}b');"],
      { limitMilliseconds: waitLimit, outputLimitBytes: 3 },
    );
    expect(finished.kind).toBe("stream-error");
    expect(finished.stdout).toBe("a");
    expect(finished.stdout).not.toContain("\uFFFD");
  },
  syncLimit,
);

test(
  "startChildSession caps stderr via outputLimitBytes and stops the child when exceeded",
  async () => {
    const session = startChildSession(
      [
        bun,
        "-e",
        "process.stderr.write('e'.repeat(2048)); setInterval(() => {}, 1000);",
      ],
      { outputLimitBytes: 64, limitMilliseconds: waitLimit },
    );
    const finished = await boundedWait([session.finished], {
      limitMilliseconds: waitLimit,
      what: "startChildSession stopping on stderr overflow",
    }).finally(session.stop);
    expect(finished.kind === "stream-error" && finished.stream).toBe("stderr");
    expect(finished.stderr.length).toBeLessThanOrEqual(64);
  },
  waitLimit + 5_000,
);
