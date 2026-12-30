import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnBounded } from "../../support/process.ts";

const events: string[] = [];

describe("held serial tests", () => {
  beforeEach((done) => {
    setTimeout(() => {
      events.push("before callback");
      done();
    }, 1);
  });
  beforeEach(() => {
    events.push("before");
  });
  afterEach((done) => {
    setTimeout(() => {
      events.push("after callback");
      done();
    }, 1);
  });
  afterEach(async () => {
    await Promise.resolve();
    events.push("after");
  });

  test("a callback test waits for done", (done) => {
    setTimeout(() => {
      events.push("callback body");
      done();
    }, 1);
  });
  test("an async test is awaited before its afterEach hooks", async () => {
    const child = await spawnBounded([process.execPath, "--version"], {
      cwd: import.meta.dir,
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
      boundMilliseconds: 20_000,
      outputLimitBytes: 1024,
    });
    expect(child.exit).toBe(0);
    events.push("async body");
  });
  test.each([
    ["one", 1],
    ["two", 2],
  ])("a table row keeps its arguments: %s", (name, value) => {
    events.push(`row ${name} ${value}`);
  });
});

test("each held serial test ran once, inside every hook, in Bun's order", () => {
  const around = (body: string) => [
    "before callback",
    "before",
    body,
    "after callback",
    "after",
  ];
  expect(events).toEqual([
    ...around("callback body"),
    ...around("async body"),
    ...around("row one 1"),
    ...around("row two 2"),
  ]);
});

const bodies: string[] = [];
const hooks: string[] = [];

describe("held concurrent tests", () => {
  const secondStarted = Promise.withResolvers<void>();

  afterEach(() => {
    hooks.push("outer");
  });

  describe("inside a second describe", () => {
    afterEach(() => {
      hooks.push("inner");
    });

    test.concurrent("the first waits for the second to start", async () => {
      await secondStarted.promise;
      bodies.push("first");
    });
    test.concurrent("the second lets the first go on", () => {
      bodies.push("second");
      secondStarted.resolve();
    });
  });
});

test("held concurrent tests overlapped, and each ran the afterEach hooks of both describes", () => {
  expect(bodies).toEqual(["second", "first"]);
  expect(hooks.toSorted()).toEqual(["inner", "inner", "outer", "outer"]);
});
