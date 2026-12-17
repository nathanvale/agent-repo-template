import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testFolder } from "../../support/test-folder.ts";

const root = join(import.meta.dir, "../../..");
const session = join(root, ".agents/skills/verify-template/scripts/session.sh");
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
});

function checkoutPinning(devEngines: unknown): string {
  const checkout = testFolder("session-pin-");
  folders.push(checkout);
  for (const relative of [
    "src/toolchain/toolchain.ts",
    "scripts/refusal-entry.ts",
    "generated-repository/scripts/refusal-entry.ts",
    "scripts/strict-text.ts",
    "generated-repository/scripts/strict-text.ts",
    "scripts/toolchain-catalog.ts",
    "generated-repository/scripts/toolchain-catalog.ts",
    "scripts/toolchain-diagnostics.ts",
    "scripts/toolchain-files.ts",
    "generated-repository/scripts/toolchain-files.ts",
    "scripts/toolchain-workflows.ts",
    "scripts/mise-adapter.ts",
    "scripts/process-runner.ts",
    "scripts/git-environment.ts",
  ]) {
    const target = join(checkout, relative);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, relative), target);
  }
  writeFileSync(
    join(checkout, "package.json"),
    JSON.stringify({ devEngines }, null, 2),
  );
  return checkout;
}

function launch(checkout: string) {
  const runRoot = join(checkout, "run");
  return Bun.spawnSync(["sh", session, "launch", runRoot, checkout], {
    env: { ...process.env, GIT_DIR: undefined },
    stdout: "pipe",
    stderr: "pipe",
  });
}

test("the session helper compares the running Bun with the Bun Support floor, not with a runtime listed before it", () => {
  const result = launch(
    checkoutPinning({
      runtime: { name: "node", version: "9.9.9" },
      packageManager: { name: "bun", version: ">=99.0.0", onFail: "error" },
    }),
  );
  expect(
    result.exitCode,
    `${result.stderr.toString()}${result.stdout.toString()}`,
  ).toBe(1);
  expect(result.stderr.toString()).toContain(
    `session: found Bun ${Bun.version}, below Support floor >=99.0.0.`,
  );
});

test("the session helper accepts a running Bun above the Support floor", () => {
  const checkout = checkoutPinning({
    packageManager: { name: "bun", version: ">=0.0.1", onFail: "error" },
  });
  const checked = Bun.spawnSync(
    [
      process.execPath,
      join(checkout, "src/toolchain/toolchain.ts"),
      "--check",
      join(checkout, "package.json"),
      "9.9.9",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(
    checked.exitCode,
    `${checked.stderr.toString()}${checked.stdout.toString()}`,
  ).toBe(0);
  expect(checked.stdout.toString()).toBe(">=0.0.1\n");
});

test("the session helper enforces upper bounds and formats two-bound ranges cleanly", () => {
  const aboveCheckout = checkoutPinning({
    packageManager: {
      name: "bun",
      version: ">=0.0.1 <1.0.0",
      onFail: "error",
    },
  });
  const prerelease = Bun.spawnSync(
    [
      process.execPath,
      join(aboveCheckout, "src/toolchain/toolchain.ts"),
      "--check",
      join(aboveCheckout, "package.json"),
      "1.0.0-rc.1",
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(
    prerelease.exitCode,
    `${prerelease.stderr.toString()}${prerelease.stdout.toString()}`,
  ).toBe(3);
  expect(prerelease.stdout.toString()).toBe(">=0.0.1 <1.0.0\n");

  const launched = launch(aboveCheckout);
  expect(
    launched.exitCode,
    `${launched.stderr.toString()}${launched.stdout.toString()}`,
  ).toBe(1);
  expect(launched.stderr.toString()).toContain(
    `session: found Bun ${Bun.version}, above upper bound of Support floor >=0.0.1 <1.0.0.`,
  );
  expect(launched.stderr.toString()).toContain("mise exec bun@0.0.1 --");
});

test("the session helper refuses a Bun entry with no version as having no Bun Support floor", () => {
  const result = launch(
    checkoutPinning({ packageManager: { name: "bun", onFail: "error" } }),
  );
  expect(
    result.exitCode,
    `${result.stderr.toString()}${result.stdout.toString()}`,
  ).toBe(1);
  expect(result.stderr.toString()).toContain(
    "package.json has no Bun Support floor. Repair: add",
  );
});

test("running src/toolchain/toolchain.ts exits 0 with the Support floor and exits 1 with no output when unpinned", () => {
  const validCheckout = checkoutPinning({
    packageManager: { name: "bun", version: ">=1.4.5", onFail: "error" },
  });
  const ok = Bun.spawnSync(
    [
      process.execPath,
      join(root, "src/toolchain/toolchain.ts"),
      join(validCheckout, "package.json"),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(ok.exitCode, `${ok.stderr.toString()}${ok.stdout.toString()}`).toBe(0);
  expect(ok.stdout.toString()).toBe(">=1.4.5\n");
  expect(ok.stderr.toString()).toBe("");

  const unpinnedCheckout = checkoutPinning({
    packageManager: { name: "bun", onFail: "error" },
  });
  const missing = Bun.spawnSync(
    [
      process.execPath,
      join(root, "src/toolchain/toolchain.ts"),
      join(unpinnedCheckout, "package.json"),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(
    missing.exitCode,
    `${missing.stderr.toString()}${missing.stdout.toString()}`,
  ).toBe(1);
  expect(missing.stdout.toString()).toBe("");
  expect(missing.stderr.toString()).toBe("");
});
