import { expect, test } from "bun:test";
import { join } from "node:path";
import type { BunRun } from "../../../src/dependency-advisory/dependency-advisory.ts";
import { doctor } from "../../../src/doctor/doctor.ts";
import type { SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import { inherited } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const lintTimingRoute =
  "Lint is slow? Run TIMING=1 bunx eslint . (or --stats -f json) and time rules one at a time: the first type-aware rule always looks slowest.";
const cleanAudit: BunRun = () =>
  Promise.resolve({
    stdout: "{}",
    stderr: "",
    exitCode: 0,
  });
const offlineSettingsSeam: SettingsSeam = {
  request: () =>
    Promise.resolve({ status: 503, body: null, message: "offline stub" }),
};

test("doctor omits the slow-lint route by default and prints it when asked", async () => {
  const withoutFlag = await doctor(repository, cleanAudit, undefined, {
    seam: offlineSettingsSeam,
  });
  expect(withoutFlag.results.some((entry) => entry.check === "slow-lint")).toBe(
    false,
  );

  const withFlag = await doctor(repository, cleanAudit, undefined, {
    slowLint: true,
    seam: offlineSettingsSeam,
  });
  expect(withFlag.results).toContainEqual({
    status: "ok",
    check: "slow-lint",
    detail: lintTimingRoute,
  });
});

test(
  "doctor CLI prints the slow-lint route when --slow-lint is passed",
  async () => {
    const ran = await spawnBounded(
      [process.execPath, "src/cli.ts", "doctor", "--slow-lint"],
      {
        cwd: repository,
        env: {
          ...inherited(),
          BUN_CONFIG_REGISTRY: "http://127.0.0.1:9",
        },
      },
    );
    expect(ran.exit).toBe(0);
    expect(ran.stdout).toContain("TIMING=1 bunx eslint .");
    expect(ran.stdout).toContain(lintTimingRoute);
  },
  processWatchdog(1),
);
