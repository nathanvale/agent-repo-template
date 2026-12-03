import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  commandSeam,
  originRepositoryTarget,
  type SettingsSeam,
  type RepositoryTarget,
} from "./github-seam.ts";
import { SETTINGS_DEFINITION_FILE } from "./settings-definition.ts";
import { HOSTED_CHECK_WORKFLOW_FILE } from "./workflow-checks.ts";
import { planRepositorySettings } from "./settings-apply.ts";
import { formatDriftLine } from "./settings-drift.ts";

export type SettingsDriftCheck = {
  readonly status: "ok" | "WARN";
  readonly check: string;
  readonly detail: string;
};

export type SettingsDriftOptions = {
  readonly seam?: SettingsSeam | undefined;
  readonly slug?: RepositoryTarget | undefined;
  readonly applyCommand?: string | undefined;
};

const defaultApplyCommand = "bun run repo-settings apply";

export async function repositorySettingsDriftChecks(
  root: string,
  options: SettingsDriftOptions = {},
): Promise<readonly SettingsDriftCheck[]> {
  if (
    !existsSync(join(root, SETTINGS_DEFINITION_FILE)) ||
    !existsSync(join(root, HOSTED_CHECK_WORKFLOW_FILE))
  )
    return [];

  const slug = options.slug ?? originRepositoryTarget(root);
  if (slug === undefined) return [];

  const seam = options.seam ?? commandSeam(root);
  const outcome = await planRepositorySettings(root, seam, slug);
  if (!outcome.ok) {
    return [
      {
        status: "WARN",
        check: "repo-settings",
        detail: `${outcome.message} Repair: ${outcome.repair}`,
      },
    ];
  }

  if (outcome.plan.differences.length === 0) return [];

  const applyCommand = options.applyCommand ?? defaultApplyCommand;

  return outcome.plan.differences.map((diff) => ({
    status: "WARN",
    check: `repo-settings:${diff.field}`,
    detail: `GitHub setting drifted: ${formatDriftLine(diff)}. Repair: run ${applyCommand}.`,
  }));
}
