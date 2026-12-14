import { TrialRefusal, trialStep } from "../kernel-trial/kernel-trial.ts";
import { formatCheckFailureSummary } from "../shared/check-failure-summary.ts";
import type { TrialActive } from "../shared/stop-signals.ts";
import { CliError } from "../shared/cli-error.ts";
import {
  templateUpgradeCheckLimitRefusal,
  templateUpgradeCheckLimitSeconds,
} from "../template-upgrade/template-upgrade.ts";
import { RepositoryPinRefusal, repositoryGit } from "./move-branch.ts";

export type CheckStep = readonly [string, readonly string[], number];

export type PinMoveCheckLimit = {
  readonly seconds: number;
  readonly startingRef: string;
};

export function readPinMoveCheckLimitSeconds(
  repository: string,
  packageText: string,
): number {
  const parsed: unknown = JSON.parse(packageText);
  const fields = new Map<string, unknown>(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? Object.entries(parsed)
      : [],
  );
  try {
    return templateUpgradeCheckLimitSeconds(fields);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    throw new RepositoryPinRefusal(
      "repository_invalid",
      `${error.message} in ${repository}.`,
      `${error.repair}, then run bun run pin:move again.`,
    );
  }
}

function parsesAsJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function refuseInvalidCommittedCheckLimit(repository: string): void {
  const committed = repositoryGit(repository, ["show", "HEAD:package.json"]);
  if (committed.ok && parsesAsJson(committed.stdout))
    readPinMoveCheckLimitSeconds(repository, committed.stdout);
}

function checkStepRefusal(
  error: TrialRefusal,
  step: { readonly name: string; readonly args: readonly string[] },
  where: { readonly repository: string; readonly branch: string },
  checkLimit: PinMoveCheckLimit | undefined,
): RepositoryPinRefusal {
  const { name, args } = step;
  const { repository, branch } = where;
  if (error.timedOut && checkLimit !== undefined)
    return new RepositoryPinRefusal(
      "repository_check_failed",
      `${templateUpgradeCheckLimitRefusal(`bun ${args.join(" ")}`, checkLimit.seconds)}. It ran on branch ${branch} in ${repository}.`,
      `Raise templateUpgrade.checkTimeoutSeconds in package.json on ${checkLimit.startingRef} and commit it, then run bun run pin:move again.`,
    );
  const rawDetail = error.message.split(" Repair: ")[0] ?? error.message;
  const detail = formatCheckFailureSummary({ output: rawDetail });
  const baseBranch = checkLimit?.startingRef ?? "main";
  return new RepositoryPinRefusal(
    "repository_check_failed",
    `${name} failed on branch ${branch} in ${repository}: ${detail}`,
    `Fix the failure ${name} reports, then run bun run pin:move again. If the failure predates the Pin move, confirm against ${baseBranch} (git -C ${repository} checkout ${baseBranch} && bun run check).`,
  );
}

export async function runCheckSteps(
  repository: string,
  branch: string,
  active: TrialActive,
  steps: readonly CheckStep[],
  checkLimit?: PinMoveCheckLimit,
): Promise<void> {
  for (const [name, args, limit] of steps) {
    try {
      await trialStep(repository, name, args, limit, active);
    } catch (error) {
      if (error instanceof TrialRefusal && error.code === "trial_failed")
        throw checkStepRefusal(
          error,
          { name, args },
          { repository, branch },
          checkLimit,
        );
      if (error instanceof TrialRefusal && error.code === "trial_stopped") {
        throw new RepositoryPinRefusal(
          "trial_stopped",
          `Pin move in ${repository} was stopped by ${active.stoppedBy ?? "a signal"} during ${name} on branch ${branch}.`,
          "Run bun run pin:move again when it can run to its end.",
        );
      }
      throw error;
    }
  }
}
