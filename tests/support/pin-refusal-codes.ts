import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { KernelRefusal } from "../../src/kernel/kernel.ts";
import type { TrialRefusal } from "../../src/kernel-trial/kernel-trial.ts";
import {
  moveRefusalRows,
  moveStateRows,
  pinMoveIdentity,
  pinPlanIdentity,
  pinVerifyIdentity,
  planRefusalRows,
  verifyRefusalRows,
} from "../../src/shared/pin-refusal-rows.ts";
import { ROOT } from "./bootstrap-cli-fixture.ts";

export function everyCode<Code extends string>(
  listed: {
    readonly [Each in Code]: true;
  },
): Code[] {
  return Object.keys(listed).filter((key): key is Code =>
    Object.hasOwn(listed, key),
  );
}

export const repositoryPinRefusalCodes = [
  "repository_git_failed",
  "repository_dirty",
  "repository_index_flags",
  "repository_invalid",
  "repository_pin_missing",
  "repository_check_failed",
  "repository_branch_exists",
  "repository_pin_unchanged",
  "trial_stopped",
] as const;

export const repositoryChangesetPlanErrorCodes = [
  "changeset_invalid",
  "changesets_unreadable",
  "invalid_utf8",
  "changeset_config_invalid",
  "changeset_package_missing",
  "symlink_ancestor",
  "unreadable_file",
  "worktree_status_failed",
] as const;

export const repositoryChangesetWriteErrorCodes = [
  ...repositoryChangesetPlanErrorCodes,
  "changeset_add_failed",
  "changeset_add_unexpected_files",
] as const;

export const planRepositoryCodes = [
  "repository_git_failed",
  "repository_invalid",
  "repository_pin_missing",
] as const;

const afterWriteOnlyRepositoryCodes = new Set<string>([
  "repository_check_failed",
]);

export const preWriteRepositoryCodes = repositoryPinRefusalCodes.filter(
  (code) => !afterWriteOnlyRepositoryCodes.has(code),
);

export const moveOnlyPinRefusalCodes = new Set<string>([
  "pointer_skill_unreadable",
  "pointer_skill_patch_unreadable",
]);

export const kernelRefusalCodes = everyCode<KernelRefusal["code"]>({
  kernel_repository_missing: true,
  kernel_commit_abbreviated: true,
  kernel_commit_missing: true,
  kernel_object_format_unsupported: true,
  kernel_declaration_missing: true,
  kernel_declaration_invalid: true,
  kernel_entry_unsupported: true,
});

export const trialRefusalCodes = everyCode<TrialRefusal["code"]>({
  trial_failed: true,
  trial_stopped: true,
});

export function codesInSource(relativePath: string, refusal: string): string[] {
  const source = readFileSync(join(ROOT, relativePath), "utf8");
  return [
    ...new Set(
      [
        ...source.matchAll(new RegExp(`new ${refusal}\\(\\s*"([^"]+)"`, "g")),
      ].map((match) => match[1] ?? ""),
    ),
  ].filter((code) => code !== "");
}

export const verifyStationCodes = new Set<string>(
  verifyRefusalRows(pinVerifyIdentity).map((row) => row.causeCode),
);
export const planStationCodes = new Set<string>(
  planRefusalRows(pinPlanIdentity).map((row) => row.causeCode),
);
export const moveStationCodes = new Set<string>([
  ...moveRefusalRows(pinMoveIdentity).map((row) => row.causeCode),
  ...moveStateRows().map((row) => row.causeCode),
]);
