import { expect, test } from "bun:test";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lateFailureWaitOffVariable } from "../../../scripts/test-run.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  processWatchdog,
  runOutput,
  spawnBounded,
} from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();
const token = "0123456789abcdef0123456789abcdef";

const lateTimerThrow = `import { test } from "bun:test";
test("schedules a late timer throw", () => {
  setTimeout(() => {
    throw new Error("late timer failure");
  }, 300);
});
`;

const variableHidden = `import { expect, test } from "bun:test";
test("does not see the replay variable", () => {
  expect(process.env.${lateFailureWaitOffVariable}).toBeUndefined();
});
`;

async function runWith(
  value: string | undefined | ((root: string) => string | undefined),
  tests: Readonly<Record<string, string>> = {
    "tests/last.test.ts": lateTimerThrow,
  },
) {
  const temp = folder("test-run-late-replay-temp-");
  const root = testRunSpecimen(folder, tests);
  const shown = typeof value === "function" ? value(root) : value;
  return await spawnBounded([process.execPath, "scripts/test-run.ts"], {
    cwd: root,
    env: outsideTestRun(temp, { [lateFailureWaitOffVariable]: shown }),
  });
}

function leaseName(named: string): string {
  return `late-failure-wait-${named}.lease`;
}

function switchNamed(named: string): string {
  const path = join(folder("test-run-late-replay-switch-"), leaseName(named));
  writeFileSync(path, named);
  return path;
}

function liveSwitch(): string {
  return `${token}:${switchNamed(token)}`;
}

test(
  "a live switch file from fault replay turns the late failure wait off, so a late timer throw is not caught",
  async () => {
    const run = await runWith(liveSwitch());
    expect(run.exit, runOutput(run)).toBe(0);
  },
  processWatchdog(1),
);

test(
  "the preload removes the replay variable, so a test and its children never see it",
  async () => {
    const run = await runWith(liveSwitch(), {
      "tests/hidden.test.ts": variableHidden,
    });
    expect(run.exit, runOutput(run)).toBe(0);
  },
  processWatchdog(1),
);

test.each([
  ["the variable is absent", () => undefined],
  ["the variable is empty", () => ""],
  ["the variable has no switch file path", () => token],
  [
    "the switch file does not exist",
    () => `${token}:/no/such/${leaseName(token)}`,
  ],
  [
    "the switch file is named for a different token",
    () => `${token}:${switchNamed("ffffffffffffffffffffffffffffffff")}`,
  ],
  [
    "the token is not 32 hex digits",
    () => `not-a-token:${switchNamed("not-a-token")}`,
  ],
  [
    "the switch file path is relative, even with the file there named for the token",
    (root: string) => {
      writeFileSync(join(root, leaseName(token)), token);
      return `${token}:${leaseName(token)}`;
    },
  ],
  [
    "the switch file path is a symbolic link named for the token",
    () => {
      const target = switchNamed(token);
      const link = join(folder("test-run-late-replay-link-"), leaseName(token));
      symlinkSync(target, link);
      return `${token}:${link}`;
    },
  ],
  [
    "the switch file was deleted after its replay",
    () => {
      const path = switchNamed(token);
      rmSync(path);
      return `${token}:${path}`;
    },
  ],
] as const)(
  "the late failure wait stays on and catches a late timer throw when %s",
  async (_, value) => {
    const run = await runWith(value);
    const output = runOutput(run);
    expect(run.exit, output).not.toBe(0);
    expect(output).toContain("late timer failure");
  },
  processWatchdog(1),
);
