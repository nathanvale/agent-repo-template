import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ParsedPath, ProgramsCapability } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";

export type PathBoundary = (value: string) => ParsedPath;

export type ProgramRun =
  | { readonly ok: true; readonly stdout: string }
  | {
      readonly ok: false;
      readonly detail: string;
      readonly repair?: string;
    };

const outputLimitBytes = 1_048_576;
const shutdownMilliseconds = 2_000;

export const checkoutRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
);

export function pathBoundary(): {
  readonly parse: PathBoundary;
  readonly bind: (parser: PathBoundary) => void;
} {
  let bound: PathBoundary | undefined;
  return {
    parse(value) {
      if (bound === undefined)
        throw new Error(
          "The path boundary was read before the front door contract was built. Repair: build the contract in src/cli.ts before running a command.",
        );
      return bound(value);
    },
    bind(parser) {
      bound = parser;
    },
  };
}

export async function runProgram(
  programs: ProgramsCapability,
  executable: ParsedPath,
  args: readonly string[],
  timeoutMilliseconds: number,
): Promise<ProgramRun> {
  const result = await programs.inspect({
    executable,
    args,
    timeoutMilliseconds,
    outputLimitBytes,
    shutdownMilliseconds,
  });
  const details = programDetails(result);
  if (details?.timedOut === true)
    return {
      ok: false,
      detail: `${executable} ${args.join(" ")} timed out after ${String(timeoutMilliseconds)} ms`,
    };
  if (result.outputTruncated)
    return {
      ok: false,
      detail: `${executable} ${args.join(" ")} printed more than ${String(outputLimitBytes)} bytes, so its list may be cut short`,
      repair:
        "pass a --base nearer to this branch so fewer paths are listed, then run it again.",
    };
  if (result.exitCode === 0 && result.terminationConfirmed)
    return { ok: true, stdout: result.stdout };
  const stderr = result.stderr.trim();
  return {
    ok: false,
    detail: `${executable} ${args.join(" ")} exited ${String(result.exitCode)}${stderr === "" ? "" : `: ${stderr}`}`,
  };
}
