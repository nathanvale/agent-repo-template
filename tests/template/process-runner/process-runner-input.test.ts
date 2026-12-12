import { expect, test } from "bun:test";
import {
  runChildAndWait,
  startChild,
} from "../../../scripts/process-runner.ts";
import { boundedWait } from "../../support/bounded-wait.ts";

const encoder = new TextEncoder();
const bun = process.execPath;
const waitLimit = 10_000;
const echoInput =
  "process.stdin.pipe(process.stdout); process.stdin.on('end', () => process.stderr.write('ended'));";
const pausedChild = `process.stderr.write("ready\\n");
let seen = "";
process.stdin.on("data", (chunk) => { seen += chunk; });
process.stdin.on("end", () => process.stdout.write("after " + seen));`;

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ESRCH" || code === "EPERM") return false;
    throw error;
  }
}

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

test("PI.d runChildAndWait passes input bytes, captures both streams and the exit code", () => {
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
});

test("PI.e runChildAndWait stops a child at its time limit and reports it timed out", () => {
  expect(
    runChildAndWait([bun, "-e", "setInterval(() => {}, 1000);"], {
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
});

test("PI.f runChildAndWait reports output past outputLimitBytes and keeps no more than the limit", () => {
  const finished = runChildAndWait(
    [bun, "-e", "process.stderr.write('y'.repeat(4096));"],
    { limitMilliseconds: waitLimit, outputLimitBytes: 100 },
  );
  expect({
    kind: finished.kind,
    stream: finished.kind === "stream-error" ? finished.stream : undefined,
    stderr: finished.stderr,
  }).toEqual({
    kind: "stream-error",
    stream: "stderr",
    stderr: "y".repeat(100),
  });
});

test("PI.g runChildAndWait stops the child's whole process group when it returns", () => {
  const finished = runChildAndWait(
    [
      bun,
      "-e",
      "const c = Bun.spawn(['sleep', '30'], { stdout: 'ignore', stderr: 'ignore' }); c.unref(); process.stdout.write(String(process.pid));",
    ],
    { limitMilliseconds: waitLimit, outputLimitBytes: 1_000 },
  );
  expect(finished.kind).toBe("exited");
  expect(groupAlive(Number(finished.stdout))).toBe(false);
});
