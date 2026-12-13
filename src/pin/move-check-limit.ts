import type { TrialRefusal } from "../kernel-trial/kernel-trial.ts";
import { CliError } from "../shared/cli-error.ts";
import {
  templateUpgradeCheckLimitRefusal,
  templateUpgradeCheckLimitSeconds,
} from "../template-upgrade/template-upgrade.ts";
import { RepositoryPinRefusal } from "./move-branch.ts";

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

export function checkStepRefusal(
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
  const detail = error.message.split(" Repair: ")[0] ?? error.message;
  return new RepositoryPinRefusal(
    "repository_check_failed",
    `${name} failed on branch ${branch} in ${repository}: ${detail}`,
    `Fix the failure ${name} reports, then run bun run pin:move again.`,
  );
}
