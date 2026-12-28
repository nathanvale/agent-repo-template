import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();
const runBound = 20_000;

const passing = `import { expect, test } from "bun:test";
test("passes", () => { expect(1).toBe(1); });
`;
const empty = `import { test } from "bun:test";
`;
const emptyDescribe = `import { describe, test } from "bun:test";
describe("never registers", () => { if (process.env.NEVER === "set") test("hidden", () => {}); });
`;
const onlySkip = `import { test } from "bun:test";
test["skip"]("waits for a fix [skip: tracked in a later change]", () => {});
`;
const onlyTodo = `import { test } from "bun:test";
test["todo"]("is planned [skip: not built yet]");
`;

const outsideAgentSession = {
  CLAUDECODE: undefined,
  AGENT: undefined,
  REPL_ID: undefined,
} as const;

const runFolderReport =
  / at \/\S*\/test-run-[1-9]\d*-[^/\s]+\/\.test-run-report\.xml\b/g;

function steady(stderr: string): string {
  return stderr
    .replace(runFolderReport, " at <run folder>/.test-run-report.xml")
    .replace(/\[\d+(?:\.\d+)?ms\]/g, "[<time>]");
}

async function testRun(
  tests: Readonly<Record<string, string>>,
  args: readonly string[],
  extra: Readonly<Record<string, string | undefined>> = {},
) {
  const temp = folder("test-run-temp-");
  const run = await spawnBounded(
    [process.execPath, "scripts/test-run.ts", ...args],
    {
      cwd: testRunSpecimen(folder, tests),
      env: outsideTestRun(temp, { ...outsideAgentSession, ...extra }),
      boundMilliseconds: runBound,
    },
  );
  return {
    exit: run.exit,
    stderr: steady(run.stderr),
    runFolders: readdirSync(temp).filter((name) =>
      name.startsWith("test-run-"),
    ),
  };
}

const withoutTests = (files: string) =>
  `bun test exited 0 and ran 2 test file(s), but its JUnit report at <run folder>/.test-run-report.xml lists 1, so these test file(s) ran no test:\n  ${files}\nRepair: add a test to each file named above or delete it, then run bun test <file> on it again.`;

const uncountedWithoutTests =
  "bun test exited 0 and ran 2 test file(s), but its JUnit report at <run folder>/.test-run-report.xml lists 1, so 1 test file(s) ran no test, and bun test names none of them. Repair: run bun test <file> on each test file to find each one with no test, add a test to it or delete it, then run the tests again.";

const missingReport =
  "bun test exited 0 but wrote no JUnit report at <run folder>/.test-run-report.xml, so either the test run stopped before its end and later tests never ran (a test or the code under test called process.exit), or the run held no test (an empty test file or --shard). Repair: replace each process.exit call the tests reach with process.exitCode, or inject the exit so a test can replace it (run each test file alone with bun test; the one that prints no summary holds the call), or add a test; then run the tests again.";

const zeroTestReport =
  "bun test exited 0 but its JUnit report at <run folder>/.test-run-report.xml counts 0 tests, so the test run proved nothing. Repair: give the run at least one test, then run the tests again.";

// Platform: Bun 1.5.0 writes a report for a run that holds no test; 1.4.5 writes none.
const noTestAtAll =
  Bun.semver.order(Bun.version, "1.5.0") < 0 ? missingReport : zeroTestReport;

const summary = (tests: number, files: number) =>
  `Ran ${tests} test${tests === 1 ? "" : "s"} across ${files} file${files === 1 ? "" : "s"}. [<time>]`;

const bunTotals = (pass: number, tests: number, files: number) =>
  [
    "",
    ` ${pass} pass`,
    " 0 fail",
    ` ${pass} expect() calls`,
    summary(tests, files),
  ].join("\n");

const emptyBeside = {
  "tests/a-passes.test.ts": passing,
  "tests/b-empty.test.ts": empty,
};
const givenFiles = ["./tests/a-passes.test.ts", "./tests/b-empty.test.ts"];

test(
  "one test file with no test beside a passing file fails the test run, naming the empty file the caller gave, and removes the run folder",
  async () => {
    expect(await testRun(emptyBeside, givenFiles)).toEqual({
      exit: 1,
      stderr: [
        bunTotals(1, 1, 2),
        withoutTests("tests/b-empty.test.ts"),
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

test(
  "a test file with no test that bun test found itself fails the test run, giving the count, since bun test names no passing file",
  async () => {
    expect(await testRun(emptyBeside, [])).toEqual({
      exit: 1,
      stderr: [bunTotals(1, 1, 2), uncountedWithoutTests, ""].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

test(
  "a test file whose only describe registers no test fails the test run, naming it",
  async () => {
    expect(
      await testRun(
        {
          "tests/a-passes.test.ts": passing,
          "tests/b-describe.test.ts": emptyDescribe,
        },
        ["./tests/a-passes.test.ts", "./tests/b-describe.test.ts"],
      ),
    ).toEqual({
      exit: 1,
      stderr: [
        bunTotals(1, 1, 2),
        withoutTests("tests/b-describe.test.ts"),
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

test(
  "test files holding only a skipped test or only a todo test count as holding a test, so the test run passes and lists each",
  async () => {
    expect(
      await testRun(
        {
          "tests/a-skips.test.ts": onlySkip,
          "tests/b-todo.test.ts": onlyTodo,
        },
        ["./tests/a-skips.test.ts", "./tests/b-todo.test.ts"],
      ),
    ).toEqual({
      exit: 0,
      stderr: [
        "",
        " 0 pass",
        " 1 skip",
        " 1 todo",
        " 0 fail",
        summary(2, 2),
        "Skipped: tests/a-skips.test.ts: waits for a fix [skip: tracked in a later change] (reason: tracked in a later change)",
        "Todo: tests/b-todo.test.ts: is planned [skip: not built yet] (reason: not built yet)",
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

test(
  "under --parallel=2, a test file with no test beside a passing file fails the test run",
  async () => {
    expect(await testRun(emptyBeside, ["--parallel=2", ...givenFiles])).toEqual(
      {
        exit: 1,
        stderr: [
          bunTotals(1, 1, 2),
          withoutTests("tests/b-empty.test.ts"),
          "",
        ].join("\n"),
        runFolders: [],
      },
    );
  },
  processWatchdog(1),
);

test(
  "under --shard, a test file with no test that is its shard's only file fails once, by the missing report",
  async () => {
    expect(await testRun(emptyBeside, ["--shard=2/2"])).toEqual({
      exit: 1,
      stderr: [
        "--shard=2/2: running 1/2 test files",
        "",
        " 0 pass",
        " 0 fail",
        summary(0, 1),
        noTestAtAll,
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

test(
  "under --shard, the shard without the test file with no test passes",
  async () => {
    expect(await testRun(emptyBeside, ["--shard=1/2"])).toEqual({
      exit: 0,
      stderr: [
        "--shard=1/2: running 1/2 test files",
        bunTotals(1, 1, 1),
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

test(
  "with FORCE_COLOR=1 set by the caller, the test run still reads bun test's summary line and names the test file with no test",
  async () => {
    const run = await testRun(emptyBeside, givenFiles, {
      FORCE_COLOR: "1",
      NO_COLOR: undefined,
    });
    expect({ ...run, stderr: steady(Bun.stripANSI(run.stderr)) }).toEqual({
      exit: 1,
      stderr: [
        bunTotals(1, 1, 2),
        withoutTests("tests/b-empty.test.ts"),
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

const forging = `import { test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
test("writes a complete report, then exits early", () => {
  writeFileSync(process.env.FORGED_REPORT ?? "", readFileSync(process.env.FORGED_TEXT ?? "", "utf8"));
  process.exit(0);
});
`;

const completeReport = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.01">
  <testsuite name="tests/forged.test.ts" file="tests/forged.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.01">
    <testcase name="passes" classname="" time="0.001" file="tests/forged.test.ts" line="2" assertions="1" />
  </testsuite>
</testsuites>
`;

test(
  "a complete report with no bun test summary line fails the test run with its own cause, never read as zero test files",
  async () => {
    const reports = folder("test-run-forged-");
    const report = join(reports, "junit.xml");
    const text = join(reports, "forged.txt");
    writeFileSync(text, completeReport);
    expect(
      await testRun(
        { "tests/forged.test.ts": forging },
        [
          "./tests/forged.test.ts",
          "--reporter=junit",
          `--reporter-outfile=${report}`,
        ],
        { FORGED_REPORT: report, FORGED_TEXT: text },
      ),
    ).toEqual({
      exit: 1,
      stderr: `bun test exited 0 but printed no "Ran N tests across M files." summary line, so the test run cannot show that every test file it ran holds a test. Repair: make sure no test or code under test calls process.exit or writes over standard error, then run the tests again; if Bun changed its summary line, update bunSummaryReader in test-run-report.ts.\n`,
      runFolders: [],
    });
  },
  processWatchdog(1),
);

const locking = `import { expect, test } from "bun:test";
import { chmodSync } from "node:fs";
test("passes, then locks a folder", () => { expect(1).toBe(1); chmodSync(process.env.LOCKED ?? "", 0o000); });
`;

const cannotRead = (path: string, code: string) =>
  `The test run cannot read ${path} (${code}, lstat '${path}'), so it cannot check the run. Repair: make it and its folders readable, then run the tests again.`;

async function lockedRun(
  tests: Readonly<Record<string, string>>,
  args: (locked: string) => readonly string[],
) {
  const locked = join(folder("test-run-locked-"), "locked");
  mkdirSync(locked);
  try {
    return await testRun(tests, args(locked), { LOCKED: locked });
  } finally {
    chmodSync(locked, 0o755);
  }
}

test.skipIf(process.getuid?.() === 0)(
  "a report folder a test makes unreadable fails the test run with its cause and a Repair line, and the run folder is still removed [skip: root can read the unreadable folder]",
  async () => {
    let report = "";
    const run = await lockedRun(
      { "tests/locks.test.ts": locking },
      (locked) => {
        report = join(locked, "junit.xml");
        return [
          "./tests/locks.test.ts",
          "--reporter=junit",
          `--reporter-outfile=${report}`,
        ];
      },
    );
    expect(run).toEqual({
      exit: 1,
      stderr: [
        bunTotals(1, 1, 1),
        `JUnitReportFailed: Failed to write JUnit report to ${report}`,
        `EACCES: ${report}: Permission denied (open())`,
        cannotRead(report, "EACCES: permission denied"),
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);

test.skipIf(process.getuid?.() === 0)(
  "a given test file path a test makes unreadable fails the test run with its cause and a Repair line, and the run folder is still removed [skip: root can read the unreadable folder]",
  async () => {
    let given = "";
    const run = await lockedRun(
      { "tests/z-locks.test.ts": locking },
      (locked) => {
        given = join(locked, "a-empty.test.ts");
        writeFileSync(given, empty);
        return [given, "./tests/z-locks.test.ts"];
      },
    );
    expect(run).toEqual({
      exit: 1,
      stderr: [
        bunTotals(1, 1, 2),
        cannotRead(given, "EACCES: permission denied"),
        "",
      ].join("\n"),
      runFolders: [],
    });
  },
  processWatchdog(1),
);
