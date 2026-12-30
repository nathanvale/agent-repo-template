import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  hostedCheckReportArgs,
  readTestRunReportAt,
  reportRefusals,
  testTimeoutArgs,
} from "../../support/test-run-report.ts";

const folder = ownedFolders();
const report = "/runs/junit.xml";

const shortCount = { kind: "short", ran: 3, listed: 1 } as const;

test.each([
  [
    "missing",
    reportRefusals.missing(report),
    `wrote no JUnit report at ${report}`,
    "replace each process.exit call",
  ],
  [
    "unparseable",
    reportRefusals.unparseable(report),
    `${report} is not a complete <testsuites> report`,
    "writes to that path or calls process.exit",
  ],
  [
    "special",
    reportRefusals.special(report, "FIFO"),
    `${report} holds a FIFO, not a regular file`,
    "a path that is free or holds a regular file",
  ],
  [
    "malformed",
    reportRefusals.malformed(),
    "--reporter-outfile gives bun test no report path",
    "as --reporter-outfile=<path>",
  ],
  [
    "empty",
    reportRefusals.empty(report),
    `${report} counts 0 tests`,
    "give the run at least one test",
  ],
  [
    "failed",
    reportRefusals.failed(report, 3),
    `${report} counts 3 failure(s)`,
    "find what set the exit code to 0",
  ],
  [
    "extra",
    reportRefusals.extra(report, 2, 5),
    `ran 2 test file(s), but its JUnit report at ${report} lists 5, more than it ran`,
    "nothing else writes to that path",
  ],
  [
    "short, with the files named",
    reportRefusals.short(report, {
      ...shortCount,
      named: ["a.test.ts", "b.test.ts"],
    }),
    `lists 1, so these test file(s) ran no test:\n  a.test.ts\n  b.test.ts\n`,
    "add a test to each file named above",
  ],
  [
    "short, with no file named",
    reportRefusals.short(report, { ...shortCount, named: [] }),
    "lists 1, so 2 test file(s) ran no test, and bun test names none",
    "run bun test <file> on each test file",
  ],
  [
    "unreadable",
    reportRefusals.unreadable({
      kind: "unreadable",
      path: report,
      cause: "EACCES",
    }),
    `cannot read ${report} (EACCES)`,
    "make it and its folders readable",
  ],
  [
    "unsummarised",
    reportRefusals.unsummarised({ kind: "unsummarised" }),
    "printed no",
    "writes over standard error",
  ],
  [
    "unrelayed",
    reportRefusals.unsummarised({ kind: "unrelayed", cause: "EPIPE" }),
    "failed to relay its standard error (EPIPE)",
    "do not close the pipe",
  ],
] as const)(
  "the %s refusal says what it found, then gives one Repair",
  (_kind, refusal, found, fix) => {
    const [cause, ...repairs] = refusal.split("Repair: ");
    expect(cause).toContain(found);
    expect(repairs).toHaveLength(1);
    expect(repairs[0]).toContain(fix);
  },
);

test("a report path that holds no file reads as unreadable", () => {
  expect(
    readTestRunReportAt(join(folder("report-missing-"), "junit.xml")),
  ).toEqual({
    kind: "unreadable",
  });
});

test("only a hosted check with no report path of its own gets one, in a folder that now exists", () => {
  const cwd = folder("hosted-report-");
  const results = join(cwd, ".test-results");

  expect(hostedCheckReportArgs({}, cwd)).toEqual([]);
  expect(
    hostedCheckReportArgs({ CI: "true" }, cwd, ["--reporter-outfile=own.xml"]),
  ).toEqual([]);
  expect(existsSync(results)).toBe(false);

  expect(hostedCheckReportArgs({ CI: "true" }, cwd)).toEqual([
    "--reporter=junit",
    `--reporter-outfile=${join(results, "junit.xml")}`,
  ]);
  expect(existsSync(results)).toBe(true);
});

test("the per-test timeout comes from package.json unless the run gives its own", () => {
  const cwd = folder("timeout-setting-");
  expect(testTimeoutArgs([], cwd)).toEqual({ args: [] });

  write(
    cwd,
    "package.json",
    '{ "testRun": { "testTimeoutMilliseconds": 15000 } }',
  );
  expect(testTimeoutArgs([], cwd)).toEqual({ args: ["--timeout=15000"] });
  for (const own of [["--timeout", "5"], ["--timeout=5"]])
    expect(testTimeoutArgs(own, cwd)).toEqual({ args: [] });
});
