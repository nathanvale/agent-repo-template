import { expect, test } from "bun:test";
import { runTests } from "../../../scripts/test-run.ts";
import { faultResultStoreVariable } from "../../support/fault-result-store-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();

// Platform: Bun 1.4.5's Bun.spawn with no env passes the start-up environment,
// which the preload cannot change, so only the runner puts the store off there.
const startUpStore = `import { expect, test } from "bun:test";
test("a child started with no env sees the store off", () => {
  const seen = Bun.spawnSync(["printenv", ${JSON.stringify(faultResultStoreVariable)}]);
  expect(seen.stdout.toString()).toBe("off\\n");
});
`;

test(
  "TR.f the test run starts bun test with the Fault result store off",
  async () => {
    const temp = folder("test-run-temp-");
    const root = testRunSpecimen(folder, {
      "tests/store.test.ts": startUpStore,
    });
    const lines: string[] = [];
    const { exitCode } = await runTests([], {
      cwd: root,
      env: outsideTestRun(temp, { [faultResultStoreVariable]: undefined }),
      leftoverFolders: [temp],
      strict: true,
      report: (line) => lines.push(line),
      limitMilliseconds: 20_000,
    });
    expect({ exitCode, text: lines.join("\n") }).toEqual({
      exitCode: 0,
      text: "",
    });
  },
  processWatchdog(1),
);
