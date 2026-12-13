import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as testRunModule from "../../../scripts/test-run.ts";
import { runTests } from "../../../scripts/test-run.ts";
import * as report from "../../support/test-run-report.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();
const runBound = 20_000;

const oneSecondTest = `import { expect, test } from "bun:test";
test("waits about one second", async () => {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(1).toBe(1);
});
`;

function manifest(testRun: unknown): string {
  return JSON.stringify({ name: "specimen", private: true, testRun });
}

async function testRun(
  packageJson: string | undefined,
  args: readonly string[] = [],
) {
  const root = testRunSpecimen(folder, {
    "tests/slow.test.ts": oneSecondTest,
    ...(packageJson === undefined ? {} : { "package.json": packageJson }),
  });
  const run = await spawnBounded(
    [process.execPath, "scripts/test-run.ts", ...args],
    {
      cwd: root,
      env: outsideTestRun(folder("test-run-temp-")),
      boundMilliseconds: runBound,
    },
  );
  return {
    exit: run.exit,
    timedOut: run.stderr.includes("timed out after 200ms"),
    stderr: run.stderr,
  };
}

const refusal = (shown: string) =>
  `package.json testRun is ${shown}, which gives no testTimeoutMilliseconds that is a whole number of milliseconds above 0, so the test run cannot give bun test its per-test timeout. Repair: write "testRun": { "testTimeoutMilliseconds": 15000 } with a whole number above 0, or remove it to keep Bun's own default, then run the tests again.\n`;

test(
  "TT.a a testRun.testTimeoutMilliseconds setting in package.json reaches bun test as its per-test timeout",
  async () => {
    const run = await testRun(manifest({ testTimeoutMilliseconds: 200 }));
    expect({ exit: run.exit, timedOut: run.timedOut }, run.stderr).toEqual({
      exit: 1,
      timedOut: true,
    });
  },
  processWatchdog(1),
);

test(
  "TT.b with no setting, or a package.json that sets none, bun test keeps its own default timeout",
  async () => {
    const withoutFile = await testRun(undefined);
    const withoutSetting = await testRun(JSON.stringify({ name: "specimen" }));
    expect(
      [withoutFile, withoutSetting].map(({ exit, timedOut }) => ({
        exit,
        timedOut,
      })),
      `${withoutFile.stderr}${withoutSetting.stderr}`,
    ).toEqual([
      { exit: 0, timedOut: false },
      { exit: 0, timedOut: false },
    ]);
  },
  processWatchdog(2),
);

test(
  "TT.c a --timeout the caller passes, in either form, wins over the setting",
  async () => {
    const setting = manifest({ testTimeoutMilliseconds: 200 });
    const runs = [
      await testRun(setting, ["--timeout", "5000"]),
      await testRun(setting, ["--timeout=5000"]),
    ];
    expect(
      runs.map(({ exit, timedOut }) => ({ exit, timedOut })),
      runs.map(({ stderr }) => stderr).join(""),
    ).toEqual([
      { exit: 0, timedOut: false },
      { exit: 0, timedOut: false },
    ]);
  },
  processWatchdog(2),
);

test(
  "TT.d a setting that is not a whole number above 0 is refused with its Repair before bun test starts",
  async () => {
    const zero = await testRun(manifest({ testTimeoutMilliseconds: 0 }));
    const text = await testRun(manifest({ testTimeoutMilliseconds: "200" }));
    const notObject = await testRun(manifest(200));
    const fraction = await testRun(manifest({ testTimeoutMilliseconds: 1.5 }));
    const empty = await testRun(manifest(null));
    expect(
      [zero, text, notObject, fraction, empty].map(({ exit, stderr }) => ({
        exit,
        stderr,
      })),
    ).toEqual([
      { exit: 1, stderr: refusal('{"testTimeoutMilliseconds":0}') },
      { exit: 1, stderr: refusal('{"testTimeoutMilliseconds":"200"}') },
      { exit: 1, stderr: refusal("200") },
      { exit: 1, stderr: refusal('{"testTimeoutMilliseconds":1.5}') },
      { exit: 1, stderr: refusal("null") },
    ]);
  },
  processWatchdog(5),
);

test("TT.e a package.json that is not valid JSON is refused with its Repair before bun test starts", async () => {
  const cwd = folder("test-run-broken-manifest-");
  writeFileSync(join(cwd, "package.json"), "{ not json");
  const reported: string[] = [];
  const result = await runTests([], {
    cwd,
    env: {},
    leftoverFolders: [],
    strict: false,
    report: (line) => reported.push(line),
  });
  expect({ result, reported }).toEqual({
    result: { exitCode: 1, signalCode: null },
    reported: [
      "package.json is not valid JSON (JSON Parse error: Expected '}'), so the test run cannot read its testRun setting. Repair: fix the JSON syntax in package.json, then run the tests again.",
    ],
  });
});

test("TT.f a package.json that cannot be read is refused as unreadable, not as invalid JSON", async () => {
  const cwd = folder("test-run-unread-manifest-");
  mkdirSync(join(cwd, "package.json"));
  const reported: string[] = [];
  const result = await runTests([], {
    cwd,
    env: {},
    leftoverFolders: [],
    strict: false,
    report: (line) => reported.push(line),
  });
  expect({ result, reported }).toEqual({
    result: { exitCode: 1, signalCode: null },
    reported: [
      "package.json could not be read (EISDIR: illegal operation on a directory, read), so the test run cannot read its testRun setting. Repair: make package.json a readable file, then run the tests again.",
    ],
  });
});

test("TT.g the exports the 500-line split moved stay importable from their old paths", () => {
  expect({
    testRun: [
      testRunModule.hostedCheckReportArgs,
      testRunModule.hostedCheckTestResultsFolder,
    ],
    report: [report.shortReportRefusal, report.missingSummaryRefusal],
  }).toEqual({
    testRun: [
      report.hostedCheckReportArgs,
      report.hostedCheckTestResultsFolder,
    ],
    report: [report.reportRefusals.short, report.reportRefusals.unsummarised],
  });
});
