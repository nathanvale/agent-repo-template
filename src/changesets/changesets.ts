import type { PathBoundary } from "../programs.ts";
import { changesetsGateCommand } from "./gate.ts";

export function createChangesetsGateCommand(parsePath: PathBoundary) {
  return changesetsGateCommand(parsePath);
}
