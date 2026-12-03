import { bootstrapCommand } from "./bootstrap-command.ts";
import { changesetsGateCommand } from "./changesets/gate.ts";
import { cliInventoryCheckCommand } from "./cli-inventory-command.ts";
import { commitsCheckCommand } from "./commits/command.ts";
import { kernelTrialCommand } from "./kernel-trial-command.ts";
import { pinReportCommand } from "./pin-report-command.ts";
import {
  faultReplayRunCommand,
  plantedFaultAddCommand,
} from "./planted-faults/command.ts";
import { pathBoundary } from "./programs.ts";
import { setupCommand } from "./setup/setup.ts";
import { tasksRunCommand } from "./tasks/run.ts";
import { testAreaCommand } from "./test-area/command.ts";

export const frontDoorPaths = pathBoundary();

export const frontDoorCommands = [
  bootstrapCommand(),
  changesetsGateCommand(frontDoorPaths.parse),
  cliInventoryCheckCommand(),
  commitsCheckCommand(),
  faultReplayRunCommand(),
  kernelTrialCommand(),
  pinReportCommand(),
  plantedFaultAddCommand(),
  setupCommand(frontDoorPaths.parse, process.env),
  tasksRunCommand(frontDoorPaths.parse),
  testAreaCommand(),
] as const;
