import { bootstrapCommand } from "./bootstrap-command.ts";
import { changesetsGateCommand } from "./changesets/gate.ts";
import { cliInventoryCheckCommand } from "./cli-inventory-command.ts";
import {
  commitsCheckCommand,
  commitsMessageCommand,
} from "./commits/command.ts";
import { commitsLabelsCommand } from "./commits/labels-command.ts";
import { flakyTestsCommand } from "./flaky-tests/flaky.ts";
import { kernelTrialCommand } from "./kernel-trial-command.ts";
import { pinReportCommand } from "./pin-report-command.ts";
import { plantedFaultAddCommand } from "./planted-faults/add-command.ts";
import { faultReplayRunCommand } from "./planted-faults/command.ts";
import { pathBoundary } from "./programs.ts";
import { releaseAgeWaitGateCommand } from "./release-age-wait/gate.ts";
import { repoSettingsCommand } from "./repository-settings/command.ts";
import { setupCommand } from "./setup/setup.ts";
import {
  moveUnchangedCommand,
  pathsNamingCommand,
} from "./source-layout/command.ts";
import type { FrontDoorState } from "./state-home.ts";
import { tasksRunCommand } from "./tasks/run.ts";
import { testAreaCommand } from "./test-area/command.ts";

export const frontDoorPaths = pathBoundary();

export function frontDoorCommands(
  state: FrontDoorState,
  home: string | undefined,
) {
  return [
    bootstrapCommand(state, home),
    changesetsGateCommand(frontDoorPaths.parse),
    cliInventoryCheckCommand(),
    commitsCheckCommand(),
    commitsMessageCommand(process.env),
    commitsLabelsCommand(process.env),
    faultReplayRunCommand(),
    flakyTestsCommand(frontDoorPaths.parse),
    kernelTrialCommand(),
    moveUnchangedCommand(),
    pathsNamingCommand(),
    pinReportCommand(),
    plantedFaultAddCommand(state, home),
    releaseAgeWaitGateCommand(frontDoorPaths.parse, process.env),
    repoSettingsCommand(),
    setupCommand(state, home, frontDoorPaths.parse, process.env),
    tasksRunCommand(frontDoorPaths.parse),
    testAreaCommand(),
  ] as const;
}
