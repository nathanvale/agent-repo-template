import { expect, test } from "bun:test";
import { startChild, stopLiveGroups } from "../../../scripts/process-runner.ts";

const closedStream = () =>
  new ReadableStream<Uint8Array>({ start: (c) => c.close() });

test("explicit stop disarms limitMilliseconds during grace so timedOut stays false", async () => {
  const exited = Promise.withResolvers<number>();
  let sig: NodeJS.Signals | null = null;
  const child = startChild(["slow-stop"], {
    ownGroup: false,
    limitMilliseconds: 20,
    graceMilliseconds: 500,
    spawn: () => ({
      pid: 999_999,
      stdout: closedStream(),
      stderr: closedStream(),
      exited: exited.promise,
      get signalCode() {
        return sig;
      },
      kill: (s) => {
        if (s !== "SIGTERM") return;
        setTimeout(() => {
          sig = "SIGTERM";
          exited.resolve(143);
        }, 60);
      },
    }),
  });
  child.stop();
  expect(await child.finished).toMatchObject({
    kind: "exited",
    timedOut: false,
    signalCode: "SIGTERM",
  });
});

test("limitMilliseconds above 2_147_483_647 clamps instead of overflowing to immediate timeout", async () => {
  const child = startChild(
    [process.execPath, "-e", "process.stdout.write('ok')"],
    { limitMilliseconds: 2_147_483_648 },
  );
  expect(await child.finished).toMatchObject({
    kind: "exited",
    stdout: "ok",
    exitCode: 0,
    timedOut: false,
  });
});

test("ownGroup true with pid <= 0 guards signalGroup and holdGroup from signalling group 0 or positive pids", async () => {
  for (const pid of [0, -1]) {
    const exited = Promise.withResolvers<number>();
    const child = startChild(["bad-pid"], {
      ownGroup: true,
      graceMilliseconds: 0,
      spawn: () => ({
        pid,
        stdout: closedStream(),
        stderr: closedStream(),
        exited: exited.promise,
        signalCode: null,
        kill: () => {},
      }),
    });
    child.stop();
    await stopLiveGroups(10);
    exited.resolve(0);
    expect((await child.finished).kind).toBe("exited");
  }
});
