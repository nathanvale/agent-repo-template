import type { PathBoundary } from "../programs.ts";
import { tasksRunCommand } from "./run.ts";

export function createTasksRunCommand(parsePath: PathBoundary) {
  return tasksRunCommand(parsePath);
}
