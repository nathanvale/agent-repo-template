import {
  type SpawnChild,
  startChild,
  streamErrorMessage,
} from "../scripts/process-runner.ts";
import {
  dependencyAdvisoryResults,
  type DependencyAdvisoryResult,
  type ProgramOutput,
  readAdvisoryReport,
  readDependencyPathReport,
  advisoryPackages,
} from "./dependency-advisory.ts";

export type BunRun = (args: readonly string[]) => Promise<ProgramOutput>;

export type DependencyAdvisoryChecks = {
  readonly root: string;
  readonly findings: readonly DependencyAdvisoryResult[];
};

const bunLimitMilliseconds = 30_000;

export function runBun(
  root: string,
  {
    executable = process.execPath,
    limitMilliseconds = bunLimitMilliseconds,
    spawn,
  }: {
    readonly executable?: string;
    readonly limitMilliseconds?: number;
    readonly spawn?: SpawnChild | undefined;
  } = {},
): BunRun {
  return async (args) => {
    const finished = await startChild([executable, ...args], {
      cwd: root,
      limitMilliseconds,
      spawn,
    }).finished;
    switch (finished.kind) {
      case "exited":
        return finished.timedOut
          ? { stdout: "", stderr: "", exitCode: null }
          : {
              stdout: finished.stdout,
              stderr: finished.stderr,
              exitCode: finished.exitCode,
            };
      case "stream-error": {
        const prefix = finished.stderr === "" ? "" : `${finished.stderr}\n`;
        return {
          stdout: finished.stdout,
          stderr: `${prefix}${streamErrorMessage(finished)}`,
          exitCode: null,
        };
      }
      default: {
        const unhandled: never = finished;
        throw new Error(`Unhandled child outcome: ${String(unhandled)}`);
      }
    }
  };
}

function failedOutput(error: unknown): ProgramOutput {
  return {
    stdout: "",
    stderr: error instanceof Error ? error.message : String(error),
    exitCode: null,
  };
}

export async function dependencyAdvisoryChecks(
  bun: BunRun,
  root: string,
): Promise<DependencyAdvisoryChecks> {
  const audit = await bun(["audit", "--json"]).catch(failedOutput);
  const report = readAdvisoryReport(audit);
  const installed = Object.fromEntries(
    await Promise.all(
      advisoryPackages(report).map(async (name) => {
        const why = await bun(["why", name]).catch(failedOutput);
        return [name, readDependencyPathReport(why)] as const;
      }),
    ),
  );
  return { root, findings: dependencyAdvisoryResults(report, installed) };
}
