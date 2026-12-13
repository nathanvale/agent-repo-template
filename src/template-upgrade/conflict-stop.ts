import { join } from "node:path";
import type { TemplateChangesetEntry } from "../shared/changesets.ts";
import { RECORDED_HITS_SCRIPT } from "../shared/recipe.ts";
import { writeTemplateUpgradeCommitMessage } from "./commit-message.ts";
import { type ProcessEnvMap, readCommittedBytesAt } from "./git.ts";
import type { TemplateUpgradeInputs } from "./inputs.ts";
import {
  type PackageDependencyChange,
  markedKeyConflicts,
} from "./merge/json-merge.ts";
import {
  isTemplateUpgradeConflict,
  type TemplateUpgradeCopyChange,
  type TemplateUpgradeRow,
} from "./merge/merge.ts";
import {
  type PackageFilesBefore,
  readRepositoryPackageChanges,
} from "./merge/package-changes.ts";
import { asRecord, parseJsonObjectText } from "./recorded-hits/growth.ts";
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

function committedRecordedHitsScript(
  report: TemplateUpgradeStopReport,
): boolean {
  const { repository, repositoryHead } = report.inputs;
  const bytes = readCommittedBytesAt(
    repository,
    repositoryHead,
    "package.json",
    report.env,
  );
  const manifest =
    bytes === undefined
      ? undefined
      : parseJsonObjectText(new TextDecoder().decode(bytes));
  const scripts = asRecord(manifest?.scripts);
  return scripts !== undefined && Object.hasOwn(scripts, RECORDED_HITS_SCRIPT);
}

// Platform: a conflicted package.json holds Git's conflict markers, so the
// recorded-hits decision cannot read its scripts; the merge rows decide instead.
function conflictedPackageNeedsRecording(
  report: TemplateUpgradeStopReport,
): boolean {
  const packageConflicted = report.rows.some(
    (row) =>
      row.path === "package.json" && isTemplateUpgradeConflict(row.outcome),
  );
  return packageConflicted && committedRecordedHitsScript(report);
}

function recordedHitsStepRequired(report: TemplateUpgradeStopReport): boolean {
  if (conflictedPackageNeedsRecording(report)) return true;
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

async function withMarkedKeyConflicts(
  rows: readonly TemplateUpgradeRow[],
  worktree: string,
): Promise<readonly TemplateUpgradeRow[]> {
  return await Promise.all(
    rows.map(async (row) => {
      const { keyConflicts, ...rest } = row;
      if (keyConflicts === undefined) return row;
      const text = await readTextIfFile(join(worktree, row.path));
      const marked =
        text === undefined ? [] : markedKeyConflicts(text, keyConflicts);
      return Object.freeze(
        marked.length === 0 ? rest : { ...rest, keyConflicts: marked },
      );
    }),
  );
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
    rows: await withMarkedKeyConflicts(options.rows, worktree),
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
