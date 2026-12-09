import type { ProgramsCapability } from "agent-cli-kernel";
import type { PathBoundary } from "../shared/programs.ts";
import {
  boundedMessage,
  failureWords,
  hasReadableLog,
  missingMessage,
  runTurboTasks,
  totalsOf,
} from "../turbo/turbo.ts";

export const installRepair =
  "run bun install --frozen-lockfile in the repository root, then run the same tasks again.";
export const envRepair =
  "install the system env program (part of coreutils) so it is on PATH, then run the same tasks again.";
const logRepair =
  "read each failed task's log file above, fix the failure, then run the same tasks again.";
const diagnosticRepair =
  "read the turbo output above for why turbo stopped, fix that, then run the same tasks again.";
const outputDataLimit = 65_536;

export type TasksRunOutcome =
  | { readonly kind: "missing"; readonly message: string }
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly data: {
        readonly root: string;
        readonly args: readonly string[];
        readonly failed: readonly {
          readonly packageName: string;
          readonly task: string;
          readonly logFile: string;
          readonly logMissing: boolean;
        }[];
        readonly note: string | null;
        readonly output: string;
      };
    }
  | {
      readonly kind: "passed";
      readonly message: string;
      readonly data: {
        readonly root: string;
        readonly args: readonly string[];
      };
    };

export async function executeTasksRun(
  programs: ProgramsCapability,
  parsePath: PathBoundary,
  root: string,
  args: readonly string[],
): Promise<TasksRunOutcome> {
  const ran = await runTurboTasks(programs, parsePath, root, args);
  const named = `turbo run ${args.join(" ")}`;
  if (ran.kind === "missing")
    return {
      kind: "missing",
      message: missingMessage(
        named,
        ran.detail,
        ran.program === "turbo" ? installRepair : envRepair,
      ),
    };
  if (ran.kind === "failed")
    return {
      kind: "failed",
      message: boundedMessage(
        `${named} failed: ${failureWords(ran.failed, ran.note)}`,
        ran.output,
        ran.failed.some(hasReadableLog) ? logRepair : diagnosticRepair,
      ),
      data: {
        root,
        args,
        failed: ran.failed,
        note: ran.note,
        output: ran.output.slice(-outputDataLimit),
      },
    };
  const totals = totalsOf(ran.output);
  return {
    kind: "passed",
    message: `${named} passed${totals === "" ? "." : `: ${totals}`}`,
    data: { root, args },
  };
}
