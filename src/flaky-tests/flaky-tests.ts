import type { PathBoundary } from "../programs.ts";
import type { FrontDoorState } from "../state-home.ts";
import { flakyTestsCommand } from "./flaky.ts";
import { flakyTestsRecordCommand } from "./record.ts";

export function createFlakyTestsCommand(parsePath: PathBoundary) {
  return flakyTestsCommand(parsePath);
}

export function createFlakyTestsRecordCommand(
  state: FrontDoorState,
  home: string | undefined,
  parsePath: PathBoundary,
) {
  return flakyTestsRecordCommand(state, home, parsePath);
}
