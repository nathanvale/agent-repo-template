import { expect, test } from "bun:test";
import {
  boundedWait,
  boundedWaitWith,
  type WaitTimers,
} from "../../support/bounded-wait.ts";

type FakeTimer = { readonly id: number };

function fakeTimers(): {
  readonly timers: WaitTimers<FakeTimer>;
  readonly expire: () => void;
  readonly set: number[];
  readonly cleared: number[];
} {
  const set: number[] = [];
  const cleared: number[] = [];
  const pending: (() => void)[] = [];
  return {
    timers: {
      setTimeout: (expire, milliseconds) => {
        set.push(milliseconds);
        pending.push(expire);
        return { id: set.length };
      },
      clearTimeout: (timer) => {
        cleared.push(timer.id);
      },
    },
    expire: () => {
      for (const expire of pending) expire();
    },
    set,
    cleared,
  };
}

const limit = { limitMilliseconds: 250, what: "The ready line" };

test("the first event to settle wins, and the limit's timer is cleared", async () => {
  const clock = fakeTimers();
  const value = await boundedWaitWith(
    clock.timers,
    [new Promise<string>(() => {}), Promise.resolve("ready")],
    limit,
  );
  expect({ value, set: clock.set, cleared: clock.cleared }).toEqual({
    value: "ready",
    set: [250],
    cleared: [1],
  });
});

test("an event that rejects first rejects the wait with its own error, and the timer is cleared", async () => {
  const clock = fakeTimers();
  const wait = boundedWaitWith(
    clock.timers,
    [Promise.reject(new Error("The child exited 2."))],
    limit,
  );
  expect(await wait.then(String, String)).toBe("Error: The child exited 2.");
  expect(clock.cleared).toEqual([1]);
});

test("the limit running out first rejects with an error naming the event and the limit, and the timer is cleared", async () => {
  const clock = fakeTimers();
  const wait = boundedWaitWith(
    clock.timers,
    [new Promise<string>(() => {})],
    limit,
  );
  clock.expire();
  expect(await wait.then(String, String)).toBe(
    "Error: The ready line did not happen within the bounded wait's limit of 250 ms.",
  );
  expect(clock.cleared).toEqual([1]);
});

test("boundedWait on the real clock returns the event and leaves no timer that holds the process", async () => {
  const script = `import { boundedWait } from ${JSON.stringify(
    `${import.meta.dir}/../../support/bounded-wait.ts`,
  )};
const value = await boundedWait([Promise.resolve("ready")], { limitMilliseconds: 600000, what: "The ready line" });
process.stdout.write(value);`;
  const child = Bun.spawn([process.execPath, "--eval", script], {
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
    killSignal: "SIGKILL",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ stdout, stderr, exitCode, signalCode: child.signalCode }).toEqual({
    stdout: "ready",
    stderr: "",
    exitCode: 0,
    signalCode: null,
  });
}, 30_000);

test("boundedWait on the real clock rejects at its limit", async () => {
  const wait = boundedWait([new Promise<string>(() => {})], {
    limitMilliseconds: 1,
    what: "The never line",
  });
  expect(await wait.then(String, String)).toBe(
    "Error: The never line did not happen within the bounded wait's limit of 1 ms.",
  );
});
