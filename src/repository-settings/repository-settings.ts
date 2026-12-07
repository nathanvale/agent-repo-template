import type { stateAddon } from "agent-cli-kernel/addons/state";
import { repoSettingsApplyCommand } from "./apply-command.ts";
import {
  repositorySettingsDriftChecks,
  type SettingsDriftCheck,
  type SettingsDriftOptions,
} from "./doctor-drift.ts";

export type RepositorySettingsDriftOptions = SettingsDriftOptions;

export function checkRepositorySettingsDrift(
  root: string,
  options: RepositorySettingsDriftOptions = {},
): Promise<readonly SettingsDriftCheck[]> {
  return repositorySettingsDriftChecks(root, options);
}

export function createRepoSettingsApplyCommand(
  state: ReturnType<typeof stateAddon>,
) {
  return repoSettingsApplyCommand(state);
}
