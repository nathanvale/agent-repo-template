import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../support/git-fixture.ts";
import {
  filesUnder,
  installSkills,
  sessionFreeEnvironment,
  turboSettings,
} from "../../support/doctor-home.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { runInFixture, setupFixture } from "../../support/setup-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

setDefaultTimeout(240_000);

const folder = ownedFolders();
const everySkill = ["turborepo", "domain-modeling", "taxonomy-design"] as const;

function quietTurbo(extra: Record<string, string> = {}) {
  return sessionFreeEnvironment({ TURBO_TELEMETRY_DISABLED: "1", ...extra });
}

function readyHome(): string {
  const home = folder("setup-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  return home;
}

const cleanup: string[] = [];

function track(testScript: string) {
  const fixture = setupFixture(testScript);
  cleanup.push(fixture.root, fixture.stateHome);
  return fixture;
}

afterAll(() => {
  for (const path of cleanup) rmSync(path, { recursive: true, force: true });
});

test("setup prints Ready. when the doctor passes and the build and test tasks pass", async () => {
  const fixture = track("echo passing");
  const ran = await runInFixture(
    fixture,
    ["setup", "--home", readyHome()],
    quietTurbo(),
  );
  expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  expect(ran.stdout).toContain("Ready.");
});

test("setup names the failing test step, its log and its Repair", async () => {
  const fixture = track("echo planted failure 1>&2 && exit 1");
  const ran = await runInFixture(
    fixture,
    ["setup", "--home", readyHome()],
    quietTurbo(),
  );
  expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
  expect(ran.stdout).toBe("");
  expect(ran.stderr).toContain("Setup stopped at the tasks step: failed: ");
  expect(ran.stderr).toContain("#test (log: ");
  expect(ran.stderr).toContain("planted failure");
  expect(ran.stderr).toContain(
    "Repair: read each failed task's log file above",
  );
  expect(ran.stderr).toContain("[DOMAIN_SETUP_TASKS_STEP_FAILED]");
});

test("setup stops at the doctor step, naming the failed check with its Repair, before it runs any task", async () => {
  const fixture = track("echo passing");
  rmSync(join(fixture.root, "kernel-pin.json"));
  const ran = await runInFixture(
    fixture,
    ["setup", "--home", readyHome()],
    quietTurbo(),
  );
  expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
  expect(ran.stderr).toContain("Setup stopped at the doctor step: toolchain: ");
  expect(ran.stderr).toContain("Repair: ");
  expect(ran.stderr).toContain("[DOMAIN_SETUP_DOCTOR_STEP_FAILED]");
  expect(existsSync(join(fixture.root, ".turbo"))).toBe(false);
});

test("setup still prints Ready. when only warnings remain, and names each warning with its Repair", async () => {
  const fixture = track("echo passing");
  const home = folder("setup-home-");
  const ran = await runInFixture(
    fixture,
    ["setup", "--home", home],
    quietTurbo({ CLAUDECODE: "1" }),
  );
  expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(0);
  expect(ran.stdout).toStartWith("Ready.");
  for (const check of [
    "agent-env",
    "language-server",
    "skill-turborepo",
    "skill-domain-modeling",
    "skill-taxonomy-design",
  ])
    expect(ran.stdout).toContain(`Warning [${check}]: `);
});

test("the doctor only reads: git status stays clean, a fixture home gains no file, and no turbo command runs", async () => {
  const fixture = track("echo passing");
  const home = readyHome();
  turboSettings(home, true);
  const probe = testFolder("setup-probe-");
  cleanup.push(probe);
  const marker = join(probe, "turbo-ran");
  const stub = join(probe, "turbo");
  writeFileSync(stub, `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(stub, 0o755);
  const before = filesUnder(home);
  const ran = await runInFixture(
    fixture,
    ["doctor", "--home", home],
    sessionFreeEnvironment({ PATH: `${probe}:${process.env.PATH ?? ""}` }),
  );
  expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(0);
  expect(ran.stdout).toContain("WARN telemetry: ");
  expect(git(fixture.root, "status", "--porcelain")).toBe("");
  expect(filesUnder(home)).toEqual(before);
  expect(existsSync(marker)).toBe(false);
});
