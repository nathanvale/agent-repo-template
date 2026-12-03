import { changesetsGateCommand } from "./changesets/gate.ts";
import {
  commitsCheckCommand,
  commitsMessageCommand,
} from "./commits/command.ts";
import { flakyTestsCommand } from "./flaky-tests/flaky.ts";
import { pathBoundary } from "./programs.ts";
import { repoSettingsCommand } from "./repository-settings/command.ts";
import { setupCommand } from "./setup/setup.ts";
import { tasksRunCommand } from "./tasks/run.ts";

export const frontDoorPaths = pathBoundary();

export const frontDoorCommands = [
  changesetsGateCommand(frontDoorPaths.parse),
  commitsCheckCommand(),
  commitsMessageCommand(process.env),
  flakyTestsCommand(frontDoorPaths.parse),
  repoSettingsCommand(),
  setupCommand(frontDoorPaths.parse, process.env),
  tasksRunCommand(frontDoorPaths.parse),
] as const;
