import { join } from "node:path";
import type { MiseAdapter } from "../../scripts/mise-adapter.ts";
import type { TemplateChangesetEntry } from "../shared/changesets.ts";
import {
  type FailedBranchReport,
  findFailedBranchReport,
} from "../shared/failed-branch-report.ts";
import { withTemplateUpgradeTrees } from "./bootstrap.ts";
import { planTemplateUpgradeChangeset } from "./changesets/changeset-write.ts";
import { readTemplateUpgradeChangesets } from "./changesets/changesets.ts";
import { readAddedFallowIgnorePatterns } from "./gates/fallow-ignore-read.ts";
import { type ProcessEnvMap, runGitCommand } from "./git.ts";
import type { TemplateUpgradeInputs } from "./inputs.ts";
import {
  diffTemplateUpgradeCopyChanges,
  isTemplateUpgradeConflict,
  mergeTemplateUpgradeTrees,
} from "./merge/merge.ts";
import {
  assertMiseAvailableForPlan,
  miseBunConflictRefusals,
} from "./merge/mise-lock.ts";
import {
  readPackageFilesBefore,
  readRepositoryPackageChanges,
} from "./merge/package-changes.ts";
import { findMovedPathReaders } from "./moved-paths.ts";
import { planGlossaryContractRefusals } from "./recorded-hits/names.ts";
import {
  createTemplateUpgradePlanResult,
  type TemplateUpgradePlanResult,
} from "./report.ts";
import {
  createLockedTemplateUpgradeWorktree,
  removeTemplateUpgradeWorktree,
} from "./worktree-lock.ts";
import { assertNotSymlinkPath, readTextIfFile } from "./worktree.ts";

const UTF8_DECODER = new TextDecoder("utf-8");

export function findUpgradeFailedBranchReport(
  inputs: TemplateUpgradeInputs,
  env: ProcessEnvMap,
): FailedBranchReport {
  return findFailedBranchReport({
    repository: inputs.repository,
    sourceRepository: inputs.templateRoot,
    targetCommit: inputs.targetCommit,
    branchPrefix: "template-upgrade/",
    runGit: (cwd, args) => {
      const result = runGitCommand(cwd, args, { env });
      return {
        ok: !result.timedOut && result.exitCode === 0,
        stdout: UTF8_DECODER.decode(result.stdout),
        stderr: result.timedOut
          ? "git command timed out"
          : UTF8_DECODER.decode(result.stderr),
      };
    },
  });
}

async function executePlanInWorktree(options: {
  readonly inputs: TemplateUpgradeInputs;
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly oldFolder: string;
  readonly newFolder: string;
  readonly planWorktree: string;
  readonly env: ProcessEnvMap;
  readonly mise?: MiseAdapter | undefined;
}): Promise<TemplateUpgradePlanResult> {
  const { inputs, changesets, oldFolder, newFolder, planWorktree, env, mise } =
    options;
  const before = await readPackageFilesBefore(planWorktree, inputs.layout);
  const mergedJsonTexts = new Map<string, string>();
  const rows = await mergeTemplateUpgradeTrees(
    oldFolder,
    newFolder,
    planWorktree,
    env,
    new Set<string>(),
    mergedJsonTexts,
    inputs.layout,
  );
  const afterPackage =
    mergedJsonTexts.get("package.json") ??
    (await readTextIfFile(join(planWorktree, "package.json")));
  const dependencyDiff = await readRepositoryPackageChanges({
    before,
    afterRootText: afterPackage,
    worktree: planWorktree,
    layout: inputs.layout,
    mergedJsonTexts,
  });
  const templateCopyChanges = await diffTemplateUpgradeCopyChanges(
    oldFolder,
    newFolder,
    rows,
    env,
  );
  const addedIgnorePatterns = await readAddedFallowIgnorePatterns(
    oldFolder,
    newFolder,
  );
  const conflicts = rows
    .filter((row) => isTemplateUpgradeConflict(row.outcome))
    .map((row) => row.path);
  const sharedMerges = rows
    .filter((row) => row.ownerLabel === "shared" && row.outcome === "merge")
    .map((row) => row.path);
  const movedPathReaders = await findMovedPathReaders({
    worktree: planWorktree,
    rows,
    env,
  });
  const upgradeChangeset = await planTemplateUpgradeChangeset({
    repository: inputs.repository,
    worktree: planWorktree,
    baseCommit: inputs.baseCommit,
    targetCommit: inputs.targetCommit,
    env,
  });
  assertMiseAvailableForPlan({
    rows,
    worktree: planWorktree,
    env,
    mise,
  });
  const predictedRefusals = [
    ...planGlossaryContractRefusals(planWorktree),
    ...miseBunConflictRefusals({
      repository: inputs.repository,
      repositoryHead: inputs.repositoryHead,
      newFolder,
      rows,
      env,
    }),
  ];
  return createTemplateUpgradePlanResult({
    inputs,
    status: conflicts.length > 0 ? "conflicts" : "planned",
    rows,
    conflicts: Object.freeze(conflicts),
    sharedMerges: Object.freeze(sharedMerges),
    dependencyChanges: dependencyDiff.changes,
    ...(dependencyDiff.unavailableReason === undefined
      ? {}
      : { dependencyChangesNotice: dependencyDiff.unavailableReason }),
    templateCopyChanges,
    changesets,
    addedFallowIgnorePatterns: addedIgnorePatterns,
    predictedRefusals,
    packageJsonText: afterPackage ?? before.rootText,
    movedPathReaders,
    ...(upgradeChangeset === undefined ? {} : { upgradeChangeset }),
    failedBranches: findUpgradeFailedBranchReport(inputs, env),
  });
}

export async function planTemplateUpgrade(
  inputs: TemplateUpgradeInputs,
  env: ProcessEnvMap = process.env,
  mise?: MiseAdapter,
): Promise<TemplateUpgradePlanResult> {
  if (inputs.baseCommit === inputs.targetCommit) {
    return createTemplateUpgradePlanResult({
      inputs,
      status: "up-to-date",
      rows: Object.freeze([]),
      conflicts: Object.freeze([]),
      sharedMerges: Object.freeze([]),
      dependencyChanges: Object.freeze([]),
      templateCopyChanges: Object.freeze([]),
      changesets: Object.freeze([]),
      failedBranches: findUpgradeFailedBranchReport(inputs, env),
    });
  }
  const changesets = readTemplateUpgradeChangesets(
    inputs.templateRoot,
    inputs.baseCommit,
    inputs.targetCommit,
    env,
  );
  await assertNotSymlinkPath(
    join(inputs.repository, ".worktrees"),
    ".worktrees",
  );
  return await withTemplateUpgradeTrees(inputs, env, async (trees) => {
    const planWorktree = join(trees.scratchFolder, "plan-worktree");
    await createLockedTemplateUpgradeWorktree({
      repository: inputs.repository,
      worktreePath: planWorktree,
      commit: inputs.repositoryHead,
      targetCommit: inputs.targetCommit,
      env,
    });
    try {
      return await executePlanInWorktree({
        inputs,
        changesets,
        oldFolder: trees.oldFolder,
        newFolder: trees.newFolder,
        planWorktree,
        env,
        mise,
      });
    } finally {
      await removeTemplateUpgradeWorktree(inputs.repository, planWorktree, env);
    }
  });
}
