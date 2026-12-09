import { existsSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import type { ProgramsCapability } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import type { PathBoundary } from "../shared/programs.ts";
import type { ReportedTask } from "./rules.ts";
import { failedTasksOf, quietFlags, summaryFileOf } from "./rules.ts";

export type TurboRun =
  | { readonly kind: "passed"; readonly output: string }
  | {
      readonly kind: "failed";
      readonly output: string;
      readonly failed: readonly ReportedTask[];
      readonly note: string | null;
    }
  | {
      readonly kind: "missing";
      readonly program: "turbo" | "env";
      readonly detail: string;
    };

const turboMilliseconds = 30 * 60 * 1_000;
const turboOutputBytes = 16 * 1_048_576;
export const shutdownMilliseconds = 5_000;
const packageRunnerBin = /[\\/]node_modules[\\/]\.bin[\\/]?$/;

export function turboBinary(root: string): string {
  return join(root, "node_modules", ".bin", "turbo");
}

function realFolder(folder: string): string {
  return existsSync(folder) ? realpathSync(folder) : resolve(folder);
}

function within(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return !path.startsWith("..") && !isAbsolute(path);
}

function binBunAddsForRoot(root: string, entry: string): boolean {
  if (!packageRunnerBin.test(entry)) return false;
  const folder = realFolder(resolve(entry, "..", ".."));
  const realRoot = realFolder(root);
  return within(realRoot, folder) || within(folder, realRoot);
}

function pathWithoutBunRunBins(root: string, path: string): string {
  const entries = path.split(delimiter);
  const firstShellEntry = entries.findIndex(
    (entry) => !binBunAddsForRoot(root, entry),
  );
  return firstShellEntry === -1
    ? ""
    : entries.slice(firstShellEntry).join(delimiter);
}

function readSummary(root: string, output: string): unknown {
  const named = summaryFileOf(output);
  if (named === undefined) return undefined;
  const file = resolve(root, named);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function failedRun(root: string, output: string, note: string | null) {
  const summary = readSummary(root, output);
  const failed = failedTasksOf(summary).map((task) => {
    const logFile = task.logFile === "" ? "" : join(root, task.logFile);
    return {
      ...task,
      logFile,
      logMissing: logFile !== "" && !existsSync(logFile),
    };
  });
  return {
    kind: "failed",
    output,
    failed,
    note:
      note ??
      (summary === undefined
        ? "turbo wrote no run summary, so no failed task can be named"
        : null),
  } as const;
}

function timeoutWords(milliseconds: number): string {
  return milliseconds % 60_000 === 0
    ? `${String(milliseconds / 60_000)} minutes`
    : `${String(Math.round(milliseconds / 1_000))} seconds`;
}

export async function runTurboTasks(
  programs: ProgramsCapability,
  parsePath: PathBoundary,
  root: string,
  args: readonly string[],
  timeoutMilliseconds = turboMilliseconds,
): Promise<TurboRun> {
  const turbo = turboBinary(root);
  const env = Bun.which("env");
  if (!existsSync(turbo))
    return {
      kind: "missing",
      program: "turbo",
      detail: `${turbo} does not exist`,
    };
  if (env === null)
    return {
      kind: "missing",
      program: "env",
      detail: "the env program is not on PATH",
    };
  const result = await programs.inspect({
    executable: parsePath(env),
    args: [
      `PATH=${pathWithoutBunRunBins(root, process.env.PATH ?? "")}`,
      turbo,
      "run",
      ...args,
      ...quietFlags,
      `--cwd=${root}`,
    ],
    timeoutMilliseconds,
    outputLimitBytes: turboOutputBytes,
    shutdownMilliseconds,
  });
  const output = `${result.stdout}\n${result.stderr}`;
  if (programDetails(result)?.timedOut === true)
    return failedRun(
      root,
      output,
      `turbo run timed out after ${timeoutWords(timeoutMilliseconds)}`,
    );
  if (result.exitCode === 0 && result.terminationConfirmed)
    return { kind: "passed", output };
  return failedRun(root, output, null);
}
