import {
  RepositoryUnreadableError,
  runTestArea,
  type TestAreaOutcome,
} from "./area.ts";

export type TestAreaResult = TestAreaOutcome;

export function isRepositoryUnreadableError(error: unknown): error is Error {
  return error instanceof RepositoryUnreadableError;
}

export function executeTestArea(
  root: string,
  area: string,
  options: readonly string[] = [],
): Promise<TestAreaResult> {
  return runTestArea(root, area, options);
}
