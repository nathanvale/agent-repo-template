import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ParsedPath, ProgramsCapability } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import {
  gitHardening,
  repositoryLocation,
} from "../../scripts/git-environment.ts";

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
  "..",
);

export function resolveCheckoutRoot(root?: string): string {
  return resolve(root ?? checkoutRoot);
}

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
  if (result.kind === "not-started")
    return {
      ok: false,
      detail: `${executable} could not start (${result.code}): ${result.message}`,
      repair: `check that ${executable} is installed and runnable, then run it again.`,
    };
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

export const gitMissingRepairs = {
  git: "Install git so it is on PATH.",
  env: "Install the system env program (part of coreutils) so it is on PATH.",
} as const;

export function findGitPrograms():
  | { readonly git: string; readonly env: string }
  | keyof typeof gitMissingRepairs {
  const git = Bun.which("git");
  if (git === null) return "git";
  const env = Bun.which("env");
  return env === null ? "env" : { git, env };
}

const gitEnvPrefix: readonly string[] = [
  ...repositoryLocation.flatMap((name) => ["-u", name]),
  ...Object.entries(gitHardening).map(([name, value]) => `${name}=${value}`),
];

export function gitProgramRunner(
  programs: ProgramsCapability,
  env: ParsedPath,
  git: string,
  root: string,
  timeoutMilliseconds: number,
): (args: readonly string[]) => Promise<ProgramRun> {
  const prefix = [...gitEnvPrefix, git, "-C", root];
  return (args) =>
    runProgram(programs, env, [...prefix, ...args], timeoutMilliseconds);
}
