import { expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runTests, stopProcess } from "../../../scripts/test-run.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();
const runBound = 20_000;

const earlyExit = `import { expect, test } from "bun:test";
test("passes", () => { expect(1).toBe(1); });
test("exits early", () => { process.exit(0); });
test("fails after the early exit", () => { expect(1).toBe(2); });
`;

const laterFailure = `import { expect, test } from "bun:test";
test("fails in a later file", () => { expect(1).toBe(2); });
`;

const passing = `import { expect, test } from "bun:test";
test("passes", () => { expect(1).toBe(1); });
`;

const missingReport = (path: string) =>
  `bun test exited 0 but wrote no JUnit report at ${path}, so either the test run stopped before its end and later tests never ran (a test or the code under test called process.exit), or the run held no test (an empty test file or --shard). Repair: replace each process.exit call the tests reach with process.exitCode, or inject the exit so a test can replace it (run each test file alone with bun test; the one that prints no summary holds the call), or add a test; then run the tests again.`;

const unparseableReport = (path: string) =>
  `bun test exited 0 but its JUnit report at ${path} is not a complete <testsuites> report with tests and failures counts, so the test run cannot show that it reached its end. Repair: make sure no test or code under test writes to that path or calls process.exit, then run the tests again.`;

const emptyReport = (path: string) =>
  `bun test exited 0 but its JUnit report at ${path} counts 0 tests, so the test run proved nothing. Repair: give the run at least one test, then run the tests again.`;

const failedReport = (path: string, failures: number) =>
  `bun test exited 0 but its JUnit report at ${path} counts ${failures} failure(s), so the exit code hid failed tests. Repair: find what set the exit code to 0 after a failure (process.exit(0) or process.exitCode = 0 in a test, a hook or the code under test), remove it, then run the tests again.`;

const runFolderReport =
  / at \/\S*\/test-run-[1-9]\d*-[^/\s]+\/\.test-run-report\.xml,/;

function withRunFolderReport(text: string): string {
  return text.replace(
    runFolderReport,
    " at <run folder>/.test-run-report.xml,",
  );
}

async function runIn(
  tests: Readonly<Record<string, string>>,
  args: readonly string[] = [],
  extra: Readonly<Record<string, string>> = {},
) {
  const temp = folder("test-run-temp-");
  const lines: string[] = [];
  const { exitCode: exit } = await runTests(args, {
    cwd: testRunSpecimen(folder, tests),
    env: outsideTestRun(temp, extra),
    leftoverFolders: [temp],
    strict: true,
    report: (line) => lines.push(line),
    limitMilliseconds: runBound,
  });
  return { exit, text: withRunFolderReport(lines.join("\n")) };
}

test(
  "a test that calls process.exit(0) before a failing test makes bun test exit 0, and the test run fails naming the early exit",
  async () => {
    const temp = folder("test-run-temp-");
    const root = testRunSpecimen(folder, {
      "tests/a-early.test.ts": earlyExit,
      "tests/b-later.test.ts": laterFailure,
    });
    // Platform: bun test runs ./ paths in argument order, but treats a bare
    // tests/... argument as a filter run in directory order, which differs
    // between macOS and Linux.
    const files = ["./tests/a-early.test.ts", "./tests/b-later.test.ts"];
    const plain = await spawnBounded([process.execPath, "test", ...files], {
      cwd: root,
      env: outsideTestRun(temp),
    });
    expect(plain.exit).toBe(0);
    const run = await spawnBounded(
      [process.execPath, "scripts/test-run.ts", ...files],
      { cwd: root, env: outsideTestRun(temp) },
    );
    expect({
      exit: run.exit,
      stderr: withRunFolderReport(run.stderr),
    }).toEqual({
      exit: 1,
      stderr: `${missingReport("<run folder>/.test-run-report.xml")}\n`,
    });
  },
  processWatchdog(2),
);

test(
  "under CI, the early exit fails the test run through the Hosted check's JUnit report, even when an earlier run left one there",
  async () => {
    const temp = folder("test-run-temp-");
    const root = testRunSpecimen(folder, {
      "tests/a-early.test.ts": earlyExit,
    });
    const hostedReport = join(root, ".test-results", "junit.xml");
    mkdirSync(join(root, ".test-results"));
    writeFileSync(
      hostedReport,
      '<testsuites name="bun test" tests="1" failures="0"></testsuites>\n',
    );
    const run = await spawnBounded(
      [process.execPath, "scripts/test-run.ts", "tests/a-early.test.ts"],
      { cwd: root, env: outsideTestRun(temp, { CI: "true" }) },
    );
    expect({
      exit: run.exit,
      stderr: run.stderr,
      report: existsSync(hostedReport),
    }).toEqual({
      exit: 1,
      stderr: `${missingReport(hostedReport)}\n`,
      report: false,
    });
  },
  processWatchdog(1),
);

const exitCalls = ["process.exit(0)", "process.exit()"] as const;
const exitPlaces = {
  "module load": (call) => `test("passes", () => {});\n${call};\n`,
  beforeAll: (call) =>
    `beforeAll(() => { ${call}; });\ntest("passes", () => {});\n`,
  "a test": (call) =>
    `test("passes", () => {});\ntest("exits", () => { ${call}; });\n`,
  afterEach: (call) =>
    `afterEach(() => { ${call}; });\ntest("passes", () => {});\n`,
  afterAll: (call) =>
    `afterAll(() => { ${call}; });\ntest("passes", () => {});\n`,
} as const satisfies Readonly<Record<string, (call: string) => string>>;

const exitingFile = (body: string) =>
  `import { afterAll, afterEach, beforeAll, test } from "bun:test";\n${body}`;

test(
  "every place a test file can call process.exit with code 0 fails the test run, while the same file without the call passes",
  async () => {
    const cases = Object.entries(exitPlaces).flatMap(([place, body]) =>
      exitCalls.map((call) => ({ place, call, body: body(call) })),
    );
    const results = [];
    for (const { place, call, body } of cases)
      results.push({
        place,
        call,
        ...(await runIn({
          "tests/a-first.test.ts": passing,
          "tests/b-exits.test.ts": exitingFile(body),
        })),
      });
    expect(results).toEqual(
      cases.map(({ place, call }) => ({
        place,
        call,
        exit: 1,
        text: missingReport("<run folder>/.test-run-report.xml"),
      })),
    );
    const controls = [];
    for (const [place, body] of Object.entries(exitPlaces))
      controls.push({
        place,
        ...(await runIn({
          "tests/a-first.test.ts": passing,
          "tests/b-exits.test.ts": exitingFile(body("void 0")),
        })),
      });
    expect(controls).toEqual(
      Object.keys(exitPlaces).map((place) => ({ place, exit: 0, text: "" })),
    );
  },
  processWatchdog(16),
);

test(
  "under --parallel=2, an early exit in a lone test file fails the test run, and bun test itself fails one beside another file",
  async () => {
    const exiting = {
      "tests/b-exits.test.ts": exitingFile(
        exitPlaces.afterAll("process.exit(0)"),
      ),
    };
    expect([
      await runIn(exiting, ["--parallel=2"]),
      await runIn({ ...exiting, "tests/a-first.test.ts": passing }, [
        "--parallel=2",
      ]),
    ]).toEqual([
      { exit: 1, text: missingReport("<run folder>/.test-run-report.xml") },
      { exit: 1, text: "" },
    ]);
  },
  processWatchdog(2),
);

test(
  "a test run with a real failure keeps bun test's exit code and adds no refusal",
  async () => {
    expect(
      await runIn({
        "tests/passes.test.ts": passing,
        "tests/fails.test.ts": laterFailure,
      }),
    ).toEqual({ exit: 1, text: "" });
  },
  processWatchdog(1),
);

test(
  "a caller's --reporter-outfile without --reporter=junit still gets a JUnit report, so a passing run passes and an early exit fails",
  async () => {
    const reports = folder("test-run-outfile-");
    const passed = join(reports, "passed.xml");
    const exited = join(reports, "exited.xml");
    const passingRun = await runIn({ "tests/passes.test.ts": passing }, [
      `--reporter-outfile=${passed}`,
    ]);
    const exitingRun = await runIn({ "tests/a-early.test.ts": earlyExit }, [
      "--reporter-outfile",
      exited,
    ]);
    expect({
      passingRun,
      passedReport:
        existsSync(passed) &&
        readFileSync(passed, "utf8").includes(
          '<testsuites name="bun test" tests="1"',
        ),
      exitingRun,
    }).toEqual({
      passingRun: { exit: 0, text: "" },
      passedReport: true,
      exitingRun: { exit: 1, text: missingReport(exited) },
    });
  },
  processWatchdog(2),
);

test(
  "a symbolic link left at the caller's report path is removed before bun test starts, never followed, so a report it points at cannot pass an early exit",
  async () => {
    const reports = folder("test-run-link-");
    const report = join(reports, "junit.xml");
    const target = join(reports, "earlier.xml");
    const earlier = bunReport("1", "0");
    writeFileSync(target, earlier);
    symlinkSync(target, report);
    const run = await runIn({ "tests/a-early.test.ts": earlyExit }, [
      "--reporter=junit",
      `--reporter-outfile=${report}`,
    ]);
    expect({
      run,
      link: lstatSync(report, { throwIfNoEntry: false }) !== undefined,
      target: readFileSync(target, "utf8"),
    }).toEqual({
      run: { exit: 1, text: missingReport(report) },
      link: false,
      target: earlier,
    });
  },
  processWatchdog(1),
);

const specialReport = (path: string, kind: string) =>
  `The JUnit report path ${path} holds a ${kind}, not a regular file, so the test run left it untouched and cannot read a report there. Repair: give --reporter-outfile a path that is free or holds a regular file, make sure no test or code under test creates anything at that path, then run the tests again.`;

const malformedOutfile =
  "--reporter-outfile gives bun test no report path (its value is empty, missing or another option), so the test run cannot check a report. Repair: give the path in the same argument, as --reporter-outfile=<path>, then run the tests again.";

const marking = `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("marks that bun test ran", () => { writeFileSync(process.env.RAN_MARK ?? "", ""); });
`;

const fifoMaking = `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("makes a FIFO at the report path with a writer waiting on it, then exits early", () => {
  const fifo = process.env.FIFO_REPORT ?? "";
  const made = Bun.spawnSync(["mkfifo", fifo]);
  if (made.exitCode !== 0) throw new Error(made.stderr.toString());
  const writer = Bun.spawn(["sh", "-c", 'exec 3>"$0"', fifo], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
  writer.unref();
  writeFileSync(process.env.FIFO_WRITER ?? "", String(writer.pid));
  process.exit(0);
});
`;

// Platform: mkfifo is a POSIX tool; on a platform without it (Windows) these FIFO tests skip.
const withoutMkfifo = Bun.which("mkfifo") === null;

async function spawnedRun(
  tests: Readonly<Record<string, string>>,
  args: readonly string[],
  extra: Readonly<Record<string, string>> = {},
) {
  const temp = folder("test-run-temp-");
  const root = testRunSpecimen(folder, tests);
  const run = await spawnBounded(
    [process.execPath, "scripts/test-run.ts", ...args],
    {
      cwd: root,
      env: outsideTestRun(temp, extra),
      boundMilliseconds: runBound,
    },
  );
  return { ...run, root };
}

test.skipIf(withoutMkfifo)(
  "a FIFO a test leaves at the caller's report path is refused promptly and never read, so the test run cannot hang on it",
  async () => {
    const reports = folder("test-run-fifo-");
    const report = join(reports, "junit.xml");
    const writer = join(reports, "writer.pid");
    try {
      const run = await spawnedRun(
        { "tests/fifo.test.ts": fifoMaking },
        ["./tests/fifo.test.ts", `--reporter-outfile=${report}`],
        { FIFO_REPORT: report, FIFO_WRITER: writer },
      );
      expect({
        exit: run.exit,
        stderr: run.stderr,
        fifo: lstatSync(report).isFIFO(),
      }).toEqual({
        exit: 1,
        stderr: `${specialReport(report, "FIFO")}\n`,
        fifo: true,
      });
    } finally {
      if (existsSync(writer))
        stopProcess(Number(readFileSync(writer, "utf8")), false);
    }
  },
  processWatchdog(1),
);

test.skipIf(withoutMkfifo)(
  "a FIFO at the caller's report path is refused before bun test starts, and left in place",
  async () => {
    const reports = folder("test-run-fifo-");
    const report = join(reports, "junit.xml");
    const ran = join(reports, "ran");
    const mkfifo = Bun.spawnSync(["mkfifo", report]);
    expect(
      mkfifo.exitCode,
      `${mkfifo.stderr.toString()}${mkfifo.stdout.toString()}`,
    ).toBe(0);
    const run = await spawnedRun(
      { "tests/marks.test.ts": marking },
      ["./tests/marks.test.ts", `--reporter-outfile=${report}`],
      { RAN_MARK: ran },
    );
    expect({
      exit: run.exit,
      stderr: run.stderr,
      fifo: lstatSync(report).isFIFO(),
      ran: existsSync(ran),
    }).toEqual({
      exit: 1,
      stderr: `${specialReport(report, "FIFO")}\n`,
      fifo: true,
      ran: false,
    });
  },
  processWatchdog(1),
);

test(
  "a --reporter-outfile followed by another option is refused before bun test starts, and a file named like that option is left in place",
  async () => {
    const ran = join(folder("test-run-mark-"), "ran");
    const run = await spawnedRun(
      { "tests/marks.test.ts": marking, "--reporter=dots": "kept\n" },
      ["./tests/marks.test.ts", "--reporter-outfile", "--reporter=dots"],
      { RAN_MARK: ran },
    );
    expect({
      exit: run.exit,
      stderr: run.stderr,
      kept: readFileSync(join(run.root, "--reporter=dots"), "utf8"),
      ran: existsSync(ran),
    }).toEqual({
      exit: 1,
      stderr: `${malformedOutfile}\n`,
      kept: "kept\n",
      ran: false,
    });
  },
  processWatchdog(1),
);

function bunReport(tests: string, failures: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="${tests}" assertions="1" failures="${failures}" skipped="0" time="0.01">
  <testsuite name="tests/forged.test.ts" file="tests/forged.test.ts" tests="${tests}" assertions="1" failures="${failures}" skipped="0" time="0.01">
    <testcase name="passes" classname="" time="0.001" file="tests/forged.test.ts" line="2" assertions="1" />
  </testsuite>
</testsuites>
`;
}

const forging = `import { test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
test("writes the report, then exits early", () => {
  writeFileSync(process.env.FORGED_REPORT ?? "", readFileSync(process.env.FORGED_TEXT ?? "", "utf8"));
  process.exit(0);
});
`;

async function forgedRun(text: string) {
  const reports = folder("test-run-forged-");
  const report = join(reports, "junit.xml");
  const textFile = join(reports, "forged.txt");
  writeFileSync(textFile, text);
  const run = await runIn(
    { "tests/forged.test.ts": forging },
    ["--reporter=junit", `--reporter-outfile=${report}`],
    { FORGED_REPORT: report, FORGED_TEXT: textFile },
  );
  return { report, run, written: readFileSync(report, "utf8") === text };
}

test(
  "a caller's JUnit report decides the test run when bun test exits 0: a complete report counting tests and no failure passes, and each broken count fails alone",
  async () => {
    const complete = await forgedRun(bunReport("1", "0"));
    const noTests = await forgedRun(bunReport("0", "0"));
    const failed = await forgedRun(bunReport("1", "1"));
    expect([complete, noTests, failed].map(({ written }) => written)).toEqual([
      true,
      true,
      true,
    ]);
    expect([complete.run, noTests.run, failed.run]).toEqual([
      { exit: 0, text: "" },
      { exit: 1, text: emptyReport(noTests.report) },
      { exit: 1, text: failedReport(failed.report, 1) },
    ]);
  },
  processWatchdog(3),
);

test(
  "a caller's JUnit report that is cut short or lacks a count fails the test run as not complete",
  async () => {
    const whole = bunReport("1", "0");
    const closing = whole.lastIndexOf("</testsuites>");
    const cuts = [0, 40, whole.indexOf("<testsuite "), closing, closing + 5];
    const broken: readonly (readonly [string, string])[] = [
      ...cuts.map((cut) => [`cut at ${cut}`, whole.slice(0, cut)] as const),
      ["no tests count", whole.replace(' tests="1" assertions', " assertions")],
      [
        "no failures count",
        whole.replace(
          ' failures="0" skipped="0" time="0.01">\n  <testsuite',
          ' skipped="0" time="0.01">\n  <testsuite',
        ),
      ],
      [
        "a count that is not a number",
        whole.replace(
          ' tests="1" assertions="1"',
          ' tests="one" assertions="1"',
        ),
      ],
      ["no testsuites root", whole.replaceAll("testsuites", "testsuite")],
    ];
    const results = [];
    for (const [variant, text] of broken)
      results.push({ variant, ...(await forgedRun(text)) });
    expect(
      results.map(({ variant, run, written }) => ({ variant, written, run })),
    ).toEqual(
      results.map(({ variant, report }) => ({
        variant,
        written: true,
        run: { exit: 1, text: unparseableReport(report) },
      })),
    );
  },
  processWatchdog(9),
);
