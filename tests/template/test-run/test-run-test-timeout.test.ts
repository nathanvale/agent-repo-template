import { expect, test } from "bun:test";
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
  "TT.c a --timeout the caller passes wins over the setting",
  async () => {
    const run = await testRun(manifest({ testTimeoutMilliseconds: 200 }), [
      "--timeout",
      "5000",
    ]);
    expect({ exit: run.exit, timedOut: run.timedOut }, run.stderr).toEqual({
      exit: 0,
      timedOut: false,
    });
  },
  processWatchdog(1),
);

test(
  "TT.d a setting that is not a whole number above 0 is refused with its Repair before bun test starts",
  async () => {
    const zero = await testRun(manifest({ testTimeoutMilliseconds: 0 }));
    const text = await testRun(manifest({ testTimeoutMilliseconds: "200" }));
    const notObject = await testRun(manifest(200));
    expect(
      [zero, text, notObject].map(({ exit, stderr }) => ({ exit, stderr })),
    ).toEqual([
      { exit: 1, stderr: refusal('{"testTimeoutMilliseconds":0}') },
      { exit: 1, stderr: refusal('{"testTimeoutMilliseconds":"200"}') },
      { exit: 1, stderr: refusal("200") },
    ]);
  },
  processWatchdog(3),
);
