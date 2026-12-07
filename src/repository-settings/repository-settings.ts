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
