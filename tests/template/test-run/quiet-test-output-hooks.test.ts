import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const preload = join(ROOT, "tests", "support", "test-run-folder.ts");

const hookFixture = `import { afterEach, beforeEach, describe, test } from "bun:test";
describe("a timed-out afterEach hook", () => {
  afterEach(async () => {
    await new Promise(() => {});
  }, 50);
  test("body passes, then afterEach times out", () => {
    console.log(["timed-out-after-each", "body-log-line"].join("-"));
  });
});
describe("a beforeEach failure after a passing test", () => {
  let runs = 0;
  beforeEach(() => {
    runs += 1;
    if (runs === 2) throw new Error("planted beforeEach failure");
  });
  afterEach(() => {
    if (runs === 2) throw new Error("planted afterEach after beforeEach failure");
  });
  test("first test passes and logs", () => {
    console.log(["prior-passing-before-each", "log-line"].join("-"));
  });
  test("second test fails in beforeEach", () => {
    console.log(["never-reached", "log-line"].join("-"));
  });
});
describe("describe A without afterEach", () => {
  test.concurrent("concurrent pass in A without afterEach", () => {
    console.log(["describe-a-no-hook", "log-line"].join("-"));
  });
});
describe("describe B with failing afterEach", () => {
  afterEach(() => {
    throw new Error("planted describe B afterEach failure");
  });
  test.concurrent("concurrent test in B whose afterEach fails", () => {
    console.log(["describe-b-failing-hook", "log-line"].join("-"));
  });
});
describe("nested afterEach where first passes and second fails", () => {
  afterEach(() => {
    throw new Error("planted outer second afterEach failure");
  });
  describe("inner scope with passing first afterEach", () => {
    afterEach(() => {});
    test("serial test with two afterEach hooks", () => {
      console.log(["nested-serial-second-hook", "log-line"].join("-"));
    });
    test.concurrent("concurrent test with two afterEach hooks", () => {
      console.log(["nested-concurrent-second-hook", "log-line"].join("-"));
    });
  });
});
describe("overlapping async afterEach hooks on test.concurrent", () => {
  let hookCalls = 0;
  let markFirstFinished = () => {};
  const firstFinished = new Promise<void>((resolve) => {
    markFirstFinished = resolve;
  });
  afterEach(async () => {
    hookCalls += 1;
    if (hookCalls === 1) {
      await new Promise((r) => setTimeout(r, 100));
      return;
    }
    await new Promise((r) => setTimeout(r, 20));
    throw new Error("planted overlapping second afterEach failure");
  });
  test.concurrent("overlapping test 1 finishes first and passes hook", () => {
    console.log(["overlap-passing-first", "log-line"].join("-"));
    markFirstFinished();
  });
  test.concurrent("overlapping test 2 finishes second and fails hook", async () => {
    await firstFinished;
    console.log(["overlap-failing-second", "log-line"].join("-"));
  });
});
`;

test("timed-out afterEach recovers its test logs once, and a later beforeEach failure never leaks a prior passing test's logs", () => {
  const dir = folder("quiet-test-output-hooks-");
  writeFileSync(
    join(dir, "bunfig.toml"),
    readFileSync(join(ROOT, "bunfig.toml"), "utf8").replace(
      "./tests/support/test-run-folder.ts",
      preload,
    ),
  );
  writeFileSync(join(dir, "hooks.test.ts"), hookFixture);
  const child = Bun.spawnSync([process.execPath, "test", "hooks.test.ts"], {
    cwd: dir,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
    killSignal: "SIGKILL",
  });
  const output = `${child.stdout.toString()}${child.stderr.toString()}`;
  expect(child.exitCode, output).toBe(1);
  expect(output).toContain("timed-out-after-each-body-log-line");
  expect(output.split("timed-out-after-each-body-log-line")).toHaveLength(2);
  expect(output).not.toContain("prior-passing-before-each-log-line");
  expect(output).not.toContain("describe-a-no-hook-log-line");
  expect(output).toContain("describe-b-failing-hook-log-line");
  expect(output).toContain("nested-serial-second-hook-log-line");
  expect(output).toContain("nested-concurrent-second-hook-log-line");
  expect(output).not.toContain("overlap-passing-first-log-line");
  expect(output).toContain("overlap-failing-second-log-line");
});
