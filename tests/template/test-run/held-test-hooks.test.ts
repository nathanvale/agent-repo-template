import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";

const readThisFile = () => Bun.file(import.meta.path).text();

describe("serial tests on the held test API", () => {
  const events: string[] = [];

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
    await readThisFile();
    events.push("after");
  });

  test("a callback test waits for done", (done) => {
    setTimeout(() => {
      events.push("body");
      done();
    }, 1);
  });
  test("an async test is awaited before its afterEach hooks", async () => {
    await readThisFile();
    events.push("body");
  });
  const rows: [string, number][] = [
    ["one", 1],
    ["two", 2],
  ];
  test.each(rows)("a table row keeps its arguments: %s", (name, value) => {
    expect(rows).toContainEqual([name, value]);
    events.push("body");
  });

  afterAll(() => {
    const around = [
      "before callback",
      "before",
      "body",
      "after callback",
      "after",
    ];
    expect(events).toEqual(
      Array.from(
        { length: events.length / around.length },
        () => around,
      ).flat(),
    );
  });
});

describe("concurrent tests on the held test API", () => {
  const ran = { bodies: 0, inner: 0, outer: 0 };

  afterEach(() => {
    ran.outer += 1;
  });

  describe("inside a second describe", () => {
    afterEach(() => {
      ran.inner += 1;
    });

    test.concurrent("an async body runs the afterEach hooks of both describes", async () => {
      await readThisFile();
      ran.bodies += 1;
    });
    test.concurrent("a plain body runs the afterEach hooks of both describes", () => {
      ran.bodies += 1;
    });
  });

  afterAll(() => {
    expect(ran).toEqual({
      bodies: ran.bodies,
      inner: ran.bodies,
      outer: ran.bodies,
    });
  });
});
