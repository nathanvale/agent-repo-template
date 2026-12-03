import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  commandSeam,
  parseRemoteTarget,
  type SettingsSeam,
  type RepositoryTarget,
} from "./github-seam.ts";
import {
  HOSTED_CHECK_WORKFLOW_FILE,
  SETTINGS_DEFINITION_FILE,
} from "./settings-definition.ts";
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

function originGitHubSlug(root: string): RepositoryTarget | undefined {
  const result = Bun.spawnSync(
    ["git", "remote", "get-url", "--push", "origin"],
    {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 4_000,
    },
  );
  if (result.exitCode !== 0) return undefined;
  return parseRemoteTarget(result.stdout.toString());
}

export async function repositorySettingsDriftChecks(
  root: string,
  options: SettingsDriftOptions = {},
): Promise<readonly SettingsDriftCheck[]> {
  if (
    !existsSync(join(root, SETTINGS_DEFINITION_FILE)) ||
    !existsSync(join(root, HOSTED_CHECK_WORKFLOW_FILE))
  )
    return [];

  const slug = options.slug ?? originGitHubSlug(root);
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
