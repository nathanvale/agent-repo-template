import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { programsAddon } from "agent-cli-kernel/addons/programs";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { pendingCommand } from "../../../src/pending/command.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pathBoundary } from "../../../src/shared/programs.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { setupCommand } from "../../../src/setup/command.ts";
import {
  installSkills,
  sessionFreeEnvironment,
  turboSettings,
} from "../../support/doctor-home.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  fakeMiseAdapter,
  readRealToolchainPin,
} from "../../support/mise-fixture.ts";
import { setupFixture } from "../../support/setup-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const folder = ownedFolders();
const cleanup: string[] = [];
const everySkill = ["turborepo", "domain-modeling", "taxonomy-design"] as const;

afterAll(() => {
  for (const path of cleanup) rmSync(path, { recursive: true, force: true });
});

function readyHome(): string {
  const home = folder("setup-no-tasks-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  return home;
}

function inProcessSetup(stateDir: string) {
  const state = stateAddon({ root: stateDir, report: pendingIdentity });
  const paths = pathBoundary();
  const mise = fakeMiseAdapter({
    whichBun: { kind: "ok", path: "/fake/bun" },
    bunVersionAt: { kind: "ok", version: readRealToolchainPin() },
  });
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [
      pendingCommand(state, stateDir),
      setupCommand(
        state,
        stateDir,
        paths.parse,
        sessionFreeEnvironment({ TURBO_TELEMETRY_DISABLED: "1" }),
        { mise },
      ),
    ] as const,
    causes: cliCauses,
    state: state.descriptor,
    installedAddons: ["programs", "state"],
  });
  paths.bind(contract.boundary.path);
  return runInProcess(contract, {
    emergencyRecord: state.emergencyRecord,
    addons: { programs: programsAddon() },
  });
}

describe("setup --no-tasks", () => {
  test("plain setup runs turbo build and test and reports tasks ran, while failing when tests fail", async () => {
    const passing = setupFixture("echo passing");
    const failing = setupFixture("exit 1");
    cleanup.push(
      passing.root,
      passing.stateHome,
      failing.root,
      failing.stateHome,
    );
    const home = readyHome();

    const okState = testFolder("setup-plain-ok-");
    const failState = testFolder("setup-plain-fail-");
    cleanup.push(okState, failState);

    const okResult = await inProcessSetup(okState)([
      "setup",
      "--root",
      passing.root,
      "--home",
      home,
    ]);
    expect(okResult).toMatchObject({
      kind: "envelope",
      exitCode: 0,
      envelope: {
        result: {
          causeCode: "SUCCESS_COMPLETED",
          data: { tasks: "ran" },
        },
      },
    });

    const failResult = await inProcessSetup(failState)([
      "setup",
      "--root",
      failing.root,
      "--home",
      home,
    ]);
    expect(failResult).toMatchObject({
      kind: "envelope",
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_SETUP_TASKS_STEP_FAILED",
        },
      },
    });
  });

  test("setup --no-tasks skips turbo build and test even when the test task would fail, and reports tasks skipped", async () => {
    const failing = setupFixture("exit 1");
    cleanup.push(failing.root, failing.stateHome);
    const stateDir = testFolder("setup-skip-tasks-");
    cleanup.push(stateDir);

    const result = await inProcessSetup(stateDir)([
      "setup",
      "--root",
      failing.root,
      "--home",
      readyHome(),
      "--no-tasks",
    ]);
    expect(result).toMatchObject({
      kind: "envelope",
      exitCode: 0,
      envelope: {
        result: {
          causeCode: "SUCCESS_COMPLETED",
          data: { tasks: "skipped" },
        },
      },
    });
  });

  test("setup --no-tasks still runs doctor and fails when doctor reports a failure", async () => {
    const fixture = setupFixture("echo passing");
    cleanup.push(fixture.root, fixture.stateHome);
    rmSync(join(fixture.root, "mise.lock"));
    const stateDir = testFolder("setup-skip-doctor-fail-");
    cleanup.push(stateDir);

    const result = await inProcessSetup(stateDir)([
      "setup",
      "--root",
      fixture.root,
      "--home",
      readyHome(),
      "--no-tasks",
    ]);
    expect(result).toMatchObject({
      kind: "envelope",
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_SETUP_DOCTOR_STEP_FAILED",
        },
      },
    });
  });
});
