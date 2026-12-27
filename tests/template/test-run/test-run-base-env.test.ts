import { expect, test } from "bun:test";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();

const readsBase = `import { expect, test } from "bun:test";
test("sees no BASE from the shell that started the run", () => {
  expect(process.env.BASE).toBeUndefined();
});
`;

test(
  "a BASE set for a hosted check does not reach the tests, so their fixture repositories resolve their own base",
  async () => {
    const temp = folder("test-run-base-temp-");
    const root = testRunSpecimen(folder, { "tests/a.test.ts": readsBase });
    const run = await spawnBounded([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: { ...outsideTestRun(temp), BASE: "origin/main" },
    });
    expect(run.exit, `${run.stderr}${run.stdout}`).toBe(0);
    expect(`${run.stderr}${run.stdout}`).toContain("1 pass");
  },
  processWatchdog(2),
);
