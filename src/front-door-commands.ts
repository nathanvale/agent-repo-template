import { changesetsGateCommand } from "./changesets/gate.ts";
import { commitsCheckCommand } from "./commits/command.ts";
import { pathBoundary } from "./programs.ts";
import { tasksRunCommand } from "./tasks/run.ts";

export const frontDoorPaths = pathBoundary();

export const frontDoorCommands = [
  changesetsGateCommand(frontDoorPaths.parse),
  commitsCheckCommand(),
  tasksRunCommand(frontDoorPaths.parse),
] as const;
