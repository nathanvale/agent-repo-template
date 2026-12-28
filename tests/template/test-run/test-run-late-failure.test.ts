import { expect, test } from "bun:test";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  processWatchdog,
  runOutput,
  spawnBounded,
} from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();

const slowPassing = `import { expect, test } from "bun:test";
test("keeps another worker busy", async () => {
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(1).toBe(1);
});
`;

const fastPassing = `import { expect, test } from "bun:test";
test("passes quickly", () => {
  expect(1).toBe(1);
});
`;

const lateTimerThrow = `import { test } from "bun:test";
test("schedules a late timer throw", () => {
  setTimeout(() => {
    throw new Error("late timer failure");
  }, 300);
});
`;

const lateTimerWithLaterTest = `import { expect, test } from "bun:test";
test("schedules a late timer throw", () => {
  setTimeout(() => {
    throw new Error("late timer failure");
  }, 300);
});
test("keeps the same file running", async () => {
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(1).toBe(1);
});
`;

const latePromiseRejection = `import { test } from "bun:test";
test("schedules a late promise rejection", () => {
  setTimeout(() => {
    void Promise.reject(new Error("late promise rejection"));
  }, 300);
});
`;

const childOnExitThrow = `import { test } from "bun:test";
test("spawns a child whose onExit throws", () => {
  Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 300)"], {
    stdout: "ignore",
    stderr: "ignore",
    onExit() {
      throw new Error("late child exit failure");
    },
  });
});
`;

const afterAllTimerThrow = `import { afterAll, expect, test } from "bun:test";
afterAll(() => {
  setTimeout(() => {
    throw new Error("late afterAll failure");
  }, 300);
});
test("passes before afterAll schedules a late throw", () => {
  expect(1).toBe(1);
});
`;

function exitCodeTest(value: number | string): string {
  return `import { expect, test } from "bun:test";
test("sets process.exitCode", () => {
  process.exitCode = ${JSON.stringify(value)};
  expect(1).toBe(1);
});
`;
}

async function runSpecimen(
  tests: Readonly<Record<string, string>>,
  args: readonly string[] = ["--parallel=2"],
) {
  const temp = folder("test-run-late-temp-");
  const root = testRunSpecimen(folder, tests);
  return await spawnBounded(
    [process.execPath, "scripts/test-run.ts", ...args],
    {
      cwd: root,
      env: outsideTestRun(temp),
    },
  );
}

test.each([
  [
    "timer throws 300 ms after the file's only test while another file is running",
    { "tests/a.test.ts": lateTimerThrow, "tests/b.test.ts": slowPassing },
    ["--parallel=2"],
    "late timer failure",
  ],
  [
    "timer throws 300 ms after a test while a later test in the same file is running",
    {
      "tests/a.test.ts": lateTimerWithLaterTest,
      "tests/b.test.ts": fastPassing,
    },
    ["--parallel=2"],
    "late timer failure",
  ],
  [
    "late error in the very last file with nothing else running",
    { "tests/last.test.ts": lateTimerThrow },
    ["--parallel=2"],
    "late timer failure",
  ],
  [
    "late promise rejection after the file's only test",
    {
      "tests/a.test.ts": latePromiseRejection,
      "tests/b.test.ts": slowPassing,
    },
    ["--parallel=2"],
    "late promise rejection",
  ],
  [
    "child process onExit throws after a 300 ms child exits",
    { "tests/a.test.ts": childOnExitThrow, "tests/b.test.ts": slowPassing },
    ["--parallel=2"],
    "late child exit failure",
  ],
  [
    "a file's own afterAll starts a timer that throws",
    { "tests/a.test.ts": afterAllTimerThrow, "tests/b.test.ts": slowPassing },
    ["--parallel=2"],
    "late afterAll failure",
  ],
  [
    "late error in the very last file through the generated layout command shape without --parallel",
    { "tests/last.test.ts": lateTimerThrow },
    [],
    "late timer failure",
  ],
] as const)(
  "the test run fails when %s",
  async (_, tests, args, expectedMessage) => {
    const run = await runSpecimen(tests, args);
    const output = runOutput(run);
    expect(run.exit, output).not.toBe(0);
    expect(output).toContain(expectedMessage);
  },
  processWatchdog(1),
);

test(
  "the test run fails when a test sets process.exitCode = 1, naming the code and a repair",
  async () => {
    const run = await runSpecimen({
      "tests/a.test.ts": exitCodeTest(1),
      "tests/b.test.ts": fastPassing,
    });
    const output = runOutput(run);
    expect(run.exit, output).not.toBe(0);
    expect(output).toContain("process.exitCode set to 1");
    expect(output).toContain("Repair:");
  },
  processWatchdog(1),
);

test(
  "the test run fails for every non-zero process.exitCode in the class and names each coerced code",
  async () => {
    const cases: readonly (readonly [number | string, string])[] = [
      [2, "2"],
      [42, "42"],
      ["7", "7"],
    ];
    const files: Record<string, string> = {};
    for (const [index, [value]] of cases.entries())
      files[`tests/code-${index}.test.ts`] = exitCodeTest(value);
    const run = await runSpecimen(files);
    const output = runOutput(run);
    expect(run.exit, output).not.toBe(0);
    for (const [, expected] of cases) {
      expect(output).toContain(`process.exitCode set to ${expected}`);
    }
    expect(output).toContain("Repair:");
  },
  processWatchdog(1),
);

test(
  "the test run exits 0 for a clean control including explicit process.exitCode = 0",
  async () => {
    const run = await runSpecimen({
      "tests/a.test.ts": fastPassing,
      "tests/b.test.ts": exitCodeTest(0),
    });
    expect(run.exit, runOutput(run)).toBe(0);
  },
  processWatchdog(1),
);

test(
  "a clean run passes when package.json sets a per-test timeout shorter than the late failure wait",
  async () => {
    const run = await runSpecimen({
      "package.json": `${JSON.stringify({ testRun: { testTimeoutMilliseconds: 300 } })}\n`,
      "tests/a.test.ts": fastPassing,
      "tests/b.test.ts": fastPassing,
    });
    expect(run.exit, runOutput(run)).toBe(0);
  },
  processWatchdog(1),
);
