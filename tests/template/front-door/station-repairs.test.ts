import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { contractFor } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { doctorCommand } from "../../../src/doctor/command.ts";
import { flakyTestsRecordCommand } from "../../../src/flaky-tests/command.ts";
import {
  frontDoorCommands,
  frontDoorPaths,
} from "../../../src/front-door-commands.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import {
  pinMoveCommand,
  pinPlanCommand,
  pinVerifyCommand,
} from "../../../src/pin/command.ts";
import { repoSettingsApplyCommand } from "../../../src/repository-settings/command.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { stopHookCommand } from "../../../src/stop-hook/command.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const stateHome = testFolder("station-repairs-");
afterAll(() => {
  rmSync(stateHome, { recursive: true, force: true });
});

const state = stateAddon({ root: stateHome, report: pendingIdentity });

const commands = [
  doctorCommand(ROOT),
  pinVerifyCommand(ROOT),
  pinPlanCommand(ROOT),
  pinMoveCommand(ROOT, state, stateHome),
  repoSettingsApplyCommand(state),
  pendingCommand(state, stateHome),
  stopHookCommand(state, stateHome, frontDoorPaths.parse),
  flakyTestsRecordCommand(state, stateHome, frontDoorPaths.parse),
  ...frontDoorCommands(state, stateHome),
] as const;

test("front-door commands build a valid contract with declared stations", () => {
  const totalStations = commands.reduce(
    (sum, item) => sum + item.stations.length,
    0,
  );
  expect(commands.length).toBeGreaterThanOrEqual(20);
  expect(totalStations).toBeGreaterThanOrEqual(100);
  expect(() =>
    contractFor({
      cli: "bun-typescript-template",
      commands,
      causes: cliCauses,
      state: state.descriptor,
      installedAddons: ["diagnostics", "programs", "state"],
    }),
  ).not.toThrow();
});

test("no command gives two different cause codes the same repairAction text", () => {
  const refusals: string[] = [];
  for (const command of commands) {
    const causesByRepair = new Map<string, Set<string>>();
    for (const station of command.stations) {
      if (station.repairAction === null) continue;
      const causes = causesByRepair.get(station.repairAction) ?? new Set();
      causes.add(station.causeCode);
      causesByRepair.set(station.repairAction, causes);
    }
    for (const [repairAction, causes] of causesByRepair) {
      if (causes.size > 1) {
        const sorted = [...causes].sort().join(", ");
        refusals.push(
          `${command.commandIdentity}: causes ${sorted} share repairAction ${JSON.stringify(repairAction)}`,
        );
      }
    }
  }
  expect(refusals, refusals.join("\n")).toEqual([]);
});

test("every non-success station with instruction guidance matches its repairAction", () => {
  const refusals: string[] = [];
  for (const command of commands) {
    for (const station of command.stations) {
      if (station.repairAction === null) continue;
      if (!("next" in station.guidance)) continue;
      const next = station.guidance.next;
      if (next?.kind !== "instruction") continue;
      if (next.text !== station.repairAction) {
        refusals.push(
          `${station.commandIdentity}: cause ${station.causeCode} differs between guidance.next.text ${JSON.stringify(next.text)} and repairAction ${JSON.stringify(station.repairAction)}`,
        );
      }
    }
  }
  expect(refusals, refusals.join("\n")).toEqual([]);
});

test("no command declares one cause code twice with different triggers", () => {
  const refusals: string[] = [];
  for (const command of commands) {
    const triggersByCause = new Map<string, Set<string>>();
    for (const station of command.stations) {
      const triggers = triggersByCause.get(station.causeCode) ?? new Set();
      triggers.add(station.trigger);
      triggersByCause.set(station.causeCode, triggers);
    }
    for (const [causeCode, triggers] of triggersByCause) {
      if (triggers.size > 1) {
        const list = [...triggers]
          .map((trigger) => JSON.stringify(trigger))
          .join(" vs ");
        refusals.push(
          `${command.commandIdentity}: cause ${causeCode} declared with different triggers ${list}`,
        );
      }
    }
  }
  expect(refusals, refusals.join("\n")).toEqual([]);
});
