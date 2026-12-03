import { expect, test } from "bun:test";
import { join } from "node:path";
import { doctor, lintTimingRoute } from "../../../src/doctor.ts";
import { spawnBounded } from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");

test("doctor omits the slow-lint route by default and prints it when asked", async () => {
  const withoutFlag = await doctor(repository);
  expect(withoutFlag.results.some((entry) => entry.check === "slow-lint")).toBe(
    false,
  );

  const withFlag = await doctor(repository, undefined, undefined, {
    slowLint: true,
  });
  expect(withFlag.results).toContainEqual({
    status: "ok",
    check: "slow-lint",
    detail: lintTimingRoute,
  });
});

test("doctor CLI prints the slow-lint route when --slow-lint is passed", async () => {
  const ran = await spawnBounded(
    [process.execPath, "src/cli.ts", "doctor", "--slow-lint"],
    { cwd: repository },
  );
  expect(ran.exit).toBe(0);
  expect(ran.stdout).toContain("TIMING=1 bunx eslint .");
  expect(ran.stdout).toContain(lintTimingRoute);
});
