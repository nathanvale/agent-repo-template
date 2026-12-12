import { join } from "node:path";
import type { TemplateChangesetEntry } from "../shared/changesets.ts";
import { writeTemplateUpgradeCommitMessage } from "./commit-message.ts";
import type { ProcessEnvMap } from "./git.ts";
import type { TemplateUpgradeInputs } from "./inputs.ts";
import type { PackageDependencyChange } from "./merge/json-merge.ts";
import type {
  TemplateUpgradeCopyChange,
  TemplateUpgradeRow,
} from "./merge/merge.ts";
import {
  type PackageFilesBefore,
  readRepositoryPackageChanges,
} from "./merge/package-changes.ts";
import {
  noCheckTemplateUpgradeSteps,
  RECORDED_HITS_STEP,
  recordedHitsRequestFor,
} from "./recorded-hits/recorded-hits.ts";
import {
  createTemplateUpgradeApplyRun,
  skipTemplateUpgradeSteps,
  type TemplateUpgradeApplyReportOptions,
  type TemplateUpgradeApplyRun,
} from "./report.ts";
import { readTextIfFile, templateUpgradeCommitMessage } from "./worktree.ts";

export type TemplateUpgradeStopReport = TemplateUpgradeApplyReportOptions & {
  readonly worktree: string;
  readonly env: ProcessEnvMap;
  readonly rows: readonly TemplateUpgradeRow[];
  readonly dependencyChanges: readonly PackageDependencyChange[];
  readonly addedFallowIgnorePatterns: readonly string[];
};

function recordedHitsStepRequired(report: TemplateUpgradeStopReport): boolean {
  const request = recordedHitsRequestFor(
    report.worktree,
    report.inputs,
    report.env,
    report,
  );
  return noCheckTemplateUpgradeSteps(request, []).some(
    (step) => step.command === RECORDED_HITS_STEP,
  );
}

export async function createTemplateUpgradeStopRun(
  report: TemplateUpgradeStopReport,
): Promise<TemplateUpgradeApplyRun> {
  const { env, ...options } = report;
  const kept = await writeTemplateUpgradeCommitMessage({
    worktree: report.worktree,
    message: templateUpgradeCommitMessage(
      report.inputs.baseCommit,
      report.inputs.targetCommit,
      report.changesets,
      report.addedFallowIgnorePatterns,
    ),
    addedFallowIgnorePatterns: report.addedFallowIgnorePatterns,
    recordedHitsRefresh: recordedHitsStepRequired(report),
    env,
  });
  return createTemplateUpgradeApplyRun({ ...options, ...kept });
}

export async function createTemplateUpgradeResolutionRun(options: {
  readonly inputs: TemplateUpgradeInputs;
  readonly branch: string;
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly worktree: string;
  readonly env: ProcessEnvMap;
  readonly before: PackageFilesBefore;
  readonly rows: readonly TemplateUpgradeRow[];
  readonly conflicts: readonly string[];
  readonly templateCopyChanges: readonly TemplateUpgradeCopyChange[];
  readonly addedFallowIgnorePatterns: readonly string[];
}): Promise<TemplateUpgradeApplyRun> {
  const { before, worktree, ...stop } = options;
  const dependencyDiff = await readRepositoryPackageChanges({
    before,
    afterRootText: await readTextIfFile(join(worktree, "package.json")),
    worktree,
    layout: options.inputs.layout,
    mergedJsonTexts: new Map(),
  });
  return await createTemplateUpgradeStopRun({
    ...stop,
    exitCode: 5,
    status: "resolution-in-progress",
    worktree,
    steps: skipTemplateUpgradeSteps("resolution-in-progress"),
    dependencyChanges: dependencyDiff.changes,
    ...(dependencyDiff.unavailableReason === undefined
      ? {}
      : { dependencyChangesNotice: dependencyDiff.unavailableReason }),
  });
}
