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
  const pinTarget = join(checkout, "src/toolchain/toolchain.ts");
  mkdirSync(dirname(pinTarget), { recursive: true });
  copyFileSync(join(root, "src/toolchain/toolchain.ts"), pinTarget);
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

test("the session helper compares the running Bun with the Bun entry, not with a runtime listed before it", () => {
  const result = launch(
    checkoutPinning({
      runtime: { name: "node", version: "9.9.9" },
      packageManager: { name: "bun", version: "0.0.1", onFail: "error" },
    }),
  );
  expect(
    result.exitCode,
    `${result.stderr.toString()}${result.stdout.toString()}`,
  ).toBe(1);
  expect(result.stderr.toString()).toContain(
    `session: found Bun ${Bun.version}, the template pins 0.0.1.`,
  );
});

test("the session helper refuses a Bun entry with no version as having no Bun pin", () => {
  const result = launch(
    checkoutPinning({ packageManager: { name: "bun", onFail: "error" } }),
  );
  expect(
    result.exitCode,
    `${result.stderr.toString()}${result.stdout.toString()}`,
  ).toBe(1);
  expect(result.stderr.toString()).toContain(
    "package.json has no Bun pin. Repair: add",
  );
});

test("running src/toolchain/toolchain.ts exits 0 with the pinned version and exits 1 with no output when unpinned", () => {
  const validCheckout = checkoutPinning({
    packageManager: { name: "bun", version: "1.4.5", onFail: "error" },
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
  expect(ok.stdout.toString()).toBe("1.4.5\n");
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
