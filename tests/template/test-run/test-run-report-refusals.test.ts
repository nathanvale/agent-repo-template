import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  hostedCheckReportArgs,
  passBunOutput,
  readTestRunReportAt,
  reportRefusals,
  testTimeoutArgs,
} from "../../support/test-run-report.ts";

const folder = ownedFolders();
const report = "/runs/junit.xml";

test.each([
  ["missing", reportRefusals.missing(report), [report]],
  ["unparseable", reportRefusals.unparseable(report), [report]],
  ["special", reportRefusals.special(report, "FIFO"), [report, "FIFO"]],
  ["malformed", reportRefusals.malformed(), ["--reporter-outfile"]],
  ["empty", reportRefusals.empty(report), [report, "0 tests"]],
  ["failed", reportRefusals.failed(report, 3), [report, "3 failure(s)"]],
  [
    "extra",
    reportRefusals.extra(report, 2, 5),
    [report, "ran 2 test file(s)", "lists 5"],
  ],
  [
    "short, with the files named",
    reportRefusals.short(report, {
      kind: "short",
      ran: 3,
      listed: 1,
      named: ["a.test.ts", "b.test.ts"],
    }),
    [report, "ran 3 test file(s)", "lists 1", "\n  a.test.ts\n  b.test.ts\n"],
  ],
  [
    "short, with no file named",
    reportRefusals.short(report, {
      kind: "short",
      ran: 3,
      listed: 1,
      named: [],
    }),
    [report, "so 2 test file(s) ran no test"],
  ],
  [
    "unreadable",
    reportRefusals.unreadable({
      kind: "unreadable",
      path: report,
      cause: "EACCES",
    }),
    [`${report} (EACCES)`],
  ],
  [
    "unsummarised",
    reportRefusals.unsummarised({ kind: "unsummarised" }),
    ["printed no", "process.exit"],
  ],
  [
    "unrelayed",
    reportRefusals.unsummarised({ kind: "unrelayed", cause: "EPIPE" }),
    ["(EPIPE)", "do not close the pipe"],
  ],
] as const)(
  "the %s refusal says what it found, then gives one Repair",
  (_kind, refusal, facts) => {
    const [cause = "", ...repairs] = refusal.split("Repair: ");
    expect(repairs).toHaveLength(1);
    expect(repairs[0]).not.toBe("");
    for (const fact of facts) expect(refusal).toContain(fact);
    expect(cause).toMatch(/[.\n] ?$/);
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
  expect(testTimeoutArgs(["--timeout", "5"], cwd)).toEqual({ args: [] });
});

function streamOf(...chunks: readonly string[]): ReadableStream<Uint8Array> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  void (async () => {
    for (const chunk of chunks)
      await writer.write(new TextEncoder().encode(chunk));
    await writer.close();
  })().catch(() => {});
  return readable;
}

test("bun test output passes to standard error by default, and an empty chunk leaves no summary", async () => {
  expect(await passBunOutput(streamOf(""), 5_000)()).toEqual({
    kind: "unreadable",
  });
});

test("a writer that fails is reported with its cause, not read as a missing summary", async () => {
  const finished = passBunOutput(
    streamOf("Ran 2 tests across 1 file.\n"),
    5_000,
    () => Promise.reject(new Error("planted EPIPE")),
  );
  expect(await finished()).toEqual({
    kind: "unrelayed",
    cause: "planted EPIPE",
  });
});
