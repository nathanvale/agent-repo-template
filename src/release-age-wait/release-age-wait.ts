import type { PathBoundary } from "../programs.ts";
import { releaseAgeWaitGateCommand } from "./gate.ts";

export function createReleaseAgeWaitGateCommand(
  parsePath: PathBoundary,
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  return releaseAgeWaitGateCommand(parsePath, environment);
}
