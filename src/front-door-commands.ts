import { bootstrapCommand } from "./bootstrap-command.ts";
import { createChangesetsGateCommand as changesetsGateCommand } from "./changesets/changesets.ts";
import { cliInventoryCheckCommand } from "./cli-inventory-command.ts";
import {
  commitsCheckCommand,
  commitsLabelsCommand,
  commitsMessageCommand,
} from "./commits/command.ts";
import { createFlakyTestsCommand as flakyTestsCommand } from "./flaky-tests/flaky-tests.ts";
import { kernelTrialCommand } from "./kernel-trial-command.ts";
import { pinReportCommand } from "./pin-report-command.ts";
import {
  faultReplayRunCommand,
  plantedFaultAddCommand,
} from "./planted-faults/command.ts";
import { pathBoundary } from "./programs.ts";
import { createReleaseAgeWaitGateCommand as releaseAgeWaitGateCommand } from "./release-age-wait/release-age-wait.ts";
import { repoSettingsCommand } from "./repository-settings/command.ts";
import { setupCommand } from "./setup/setup.ts";
import {
  moveUnchangedCommand,
  pathsNamingCommand,
} from "./source-layout/command.ts";
import type { FrontDoorState } from "./state-home.ts";
import { createTasksRunCommand as tasksRunCommand } from "./tasks/tasks.ts";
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
