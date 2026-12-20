import { existsSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import type { ProgramsCapability } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import type { PathBoundary } from "../shared/programs.ts";
import type { FailedTask, ReportedTask } from "./rules.ts";
import { failedTasksOf, quietFlags, summaryFileOf } from "./rules.ts";

export function hasReadableLog(
  task: FailedTask & { readonly logMissing?: boolean },
): boolean {
  return task.logFile !== "" && task.logMissing !== true;
}

const colourCode = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`,
  "g",
);
const totalsLine = /^\s*(Tasks:|Cached:|Time:|>>> FULL TURBO)/;
const messageLimit = 1_900;

function plainText(output: string): string {
  return output.replace(colourCode, "");
}

export function totalsOf(output: string): string {
  return plainText(output)
    .split("\n")
    .filter((line) => totalsLine.test(line))
    .map((line) => line.trim().replace(/\s+/g, " "))
    .join("; ");
}

function oneLine(text: string): string {
  return plainText(text).replace(/\s+/g, " ").trim();
}

export function failureWords(
  failed: readonly (FailedTask & { readonly logMissing?: boolean })[],
  note: string | null,
): string {
  if (failed.length === 0)
    return note ?? "turbo named no failed task (one may have been interrupted)";
  return failed
    .map(
      ({ packageName, task, logFile, logMissing }) =>
        `${packageName}#${task} (log: ${logFile === "" ? "none" : logFile}${logMissing === true ? " (missing)" : ""})`,
    )
    .join("; ");
}

const detailLimit = 500;

export function missingMessage(
  invocation: string,
  detail: string,
  repair: string,
): string {
  const head = "Cannot run ";
  const shortDetail =
    detail.length > detailLimit
      ? `...${detail.slice(detail.length - detailLimit)}`
      : detail;
  const tail = `: ${shortDetail}. Repair: ${repair}`;
  const room = messageLimit - head.length - tail.length;
  const shortInvocation =
    invocation.length > room
      ? `${invocation.slice(0, Math.max(room - 3, 0))}...`
      : invocation;
  return `${head}${shortInvocation}${tail}`;
}

export function boundedMessage(
  lead: string,
  output: string,
  repair: string,
): string {
  const tail = `. Repair: ${repair}`;
  const leadLimit = messageLimit - tail.length;
  const shortLead =
    lead.length > leadLimit / 2 ? `${lead.slice(0, leadLimit / 2)}...` : lead;
  const room =
    messageLimit - shortLead.length - tail.length - ". Output: ...".length;
  const flat = oneLine(output);
  if (room <= 0 || flat === "") return `${shortLead}${tail}`;
  const excerpt =
    flat.length > room ? `...${flat.slice(flat.length - room)}` : flat;
  return `${shortLead}. Output: ${excerpt}${tail}`;
}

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
const shutdownMilliseconds = 5_000;
const packageRunnerBin = /[\\/]node_modules[\\/]\.bin[\\/]?$/;

function turboBinary(root: string): string {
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
  if (result.kind === "not-started")
    return failedRun(
      root,
      "",
      `turbo could not run: ${result.program} could not start (${result.code}): ${result.message}`,
    );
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
