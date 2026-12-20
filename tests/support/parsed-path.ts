import type { ParsedPath } from "agent-cli-kernel";

function isParsedPath(value: string): value is ParsedPath {
  return value !== "";
}

export function parsedPath(value: string): ParsedPath {
  if (!isParsedPath(value))
    throw new Error(
      "parsedPath was given an empty path. Repair: pass the path the command would parse.",
    );
  return value;
}
