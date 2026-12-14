import { LOCK_COMMAND } from "../../scripts/mise-adapter.ts";
import {
  formatChangesetLines,
  type TemplateChangesetEntry,
} from "../shared/changesets.ts";
import type { TemplateUpgradeChangesetPlan } from "./changesets/changeset-write.ts";
import { formatAddedFallowIgnorePatternLine } from "./gates/fallow-gate.ts";
import { formatCheckFailureSummary } from "../shared/check-failure-summary.ts";
import {
  type FailedBranchReport,
  formatFailedBranchReport,
} from "../shared/failed-branch-report.ts";
import { formatCommandPath, formatTemplateUpgradeCommand } from "./git.ts";
import type {
  JsonKeyConflict,
  JsonValue,
  PackageDependencyChange,
} from "./merge/json-merge.ts";
import type {
  TemplateUpgradeCopyChange,
  TemplateUpgradeRow,
} from "./merge/merge.ts";
import {
  formatPlanNoticeSections,
  type TemplateUpgradeApplyResult,
  type TemplateUpgradeApplyStep,
  type TemplateUpgradePlanResult,
  type TemplateUpgradeRecoverResult,
} from "./report.ts";

function formatRows(rows: readonly TemplateUpgradeRow[]): string[] {
  if (rows.length === 0) {
    return [];
  }
  const width = Math.max(...rows.map((row) => row.path.length), "Path".length);
  return [
    `${"Path".padEnd(width)}  ${"Owner".padEnd(10)}  Outcome`,
    ...rows.map((row) => {
      const outcomeText =
        row.reason === undefined
          ? row.outcome
          : `${row.outcome} (${row.reason})`;
      return `${row.path.padEnd(width)}  ${row.ownerLabel.padEnd(10)}  ${outcomeText}`;
    }),
  ];
}

function formatTargetCommitLines(
  result: Pick<
    TemplateUpgradePlanResult,
    "targetCommit" | "templateHeadNotice" | "repositoryHeadNotice"
  >,
): string[] {
  return [
    `Target commit: ${result.targetCommit}`,
    ...[result.templateHeadNotice, result.repositoryHeadNotice].filter(
      (notice): notice is string => notice !== undefined,
    ),
  ];
}

function formatAddedFallowIgnorePatternsSection(
  patterns: readonly string[] | undefined,
): string[] {
  if (patterns === undefined || patterns.length === 0) {
    return [];
  }
  return [
    "",
    "Fallow skip list changes:",
    ...patterns.map(
      (pattern) => `  ${formatAddedFallowIgnorePatternLine(pattern)}`,
    ),
  ];
}

function formatChangesetsSection(
  changesets: readonly TemplateChangesetEntry[],
): string[] {
  if (changesets.length === 0) {
    return [];
  }
  return [
    "",
    `Changesets (${changesets.length}):`,
    ...formatChangesetLines(changesets).map((line) => `  ${line}`),
  ];
}

function formatSharedMerges(sharedMerges: readonly string[]): string[] {
  if (sharedMerges.length === 0) {
    return [];
  }
  return [
    "",
    "Shared files edited by this repository (will be merged):",
    ...sharedMerges.map((path) => `  ${path}`),
  ];
}

function formatApplySteps(
  steps: readonly TemplateUpgradeApplyStep[],
): string[] {
  return steps.map((step) =>
    step.reason === undefined
      ? `${step.command}: ${step.outcome}`
      : `${step.command}: ${step.outcome} (${step.reason})`,
  );
}

function formatDependencyChanges(
  changes: readonly PackageDependencyChange[],
  unavailableReason?: string,
): string[] {
  if (unavailableReason !== undefined) {
    return [
      "",
      `package.json dependency changes: unavailable (${unavailableReason})`,
    ];
  }
  if (changes.length === 0) {
    return [];
  }
  return [
    "",
    "package.json dependency changes:",
    ...changes.map(
      (change) =>
        `  ${change.section}.${change.packageName}: ${change.before ?? "(none)"} -> ${change.after ?? "(removed)"}`,
    ),
  ];
}

function formatJsonConflictValue(value: JsonValue | undefined): string {
  return value === undefined ? "(absent)" : JSON.stringify(value);
}

function formatKeyConflictLines(
  conflicts: readonly JsonKeyConflict[] | undefined,
  indent: string,
): string[] {
  if (conflicts === undefined || conflicts.length === 0) {
    return [];
  }
  return conflicts.flatMap((conflict) => [
    `${indent}${conflict.path}:`,
    `${indent}  base: ${formatJsonConflictValue(conflict.base)}`,
    `${indent}  ours: ${formatJsonConflictValue(conflict.ours)}`,
    `${indent}  new: ${formatJsonConflictValue(conflict.next)}`,
  ]);
}

function formatTemplateCopyDiffs(
  changes: readonly TemplateUpgradeCopyChange[],
): string[] {
  if (changes.length === 0) {
    return [];
  }
  return [
    "",
    "Template changes left untouched (not written):",
    ...changes.flatMap((change) =>
      change.diff === "" ? [`  ${change.path}`] : [change.diff],
    ),
  ];
}

function formatTemplateCopyNotice(
  changes: readonly TemplateUpgradeCopyChange[],
  targetCommit: string,
): string[] {
  if (changes.length === 0) {
    return [];
  }
  return [
    "Template changes left untouched:",
    ...changes.map((change) => `  ${change.path}`),
    `Run bun run upgrade plan --repository PATH --to ${targetCommit.slice(0, 7)} to see the diff between old and new regenerated copies.`,
  ];
}

function formatPinMoveNoticeLines(pinMoveNotice: string | undefined): string[] {
  return pinMoveNotice === undefined ? [] : [pinMoveNotice];
}

function formatUpgradeChangesetLine(
  changeset: TemplateUpgradeChangesetPlan | undefined,
): string[] {
  if (changeset === undefined) {
    return [];
  }
  return [
    `Changeset: ${changeset.path} (${changeset.level}, ${changeset.summary})`,
  ];
}

function formatFailedBranchLines(
  repository: string | undefined,
  report: FailedBranchReport | undefined,
): readonly string[] {
  if (repository === undefined || report === undefined) return [];
  return formatFailedBranchReport({ repository, report });
}

export function formatPlan(
  result: TemplateUpgradePlanResult,
  repository?: string,
): string {
  const base7 = result.baseCommit.slice(0, 7);
  const target7 = result.targetCommit.slice(0, 7);
  const targetLines = formatTargetCommitLines(result);
  const failedBranchLines = formatFailedBranchLines(
    repository,
    result.failedBranches,
  );
  if (result.status === "up-to-date") {
    return `${[`Template upgrade plan: up-to-date at ${target7}`, ...targetLines, ...formatPinMoveNoticeLines(result.pinMoveNotice), ...failedBranchLines].join("\n")}\n`;
  }
  const lines = [
    `Template upgrade plan: ${base7} -> ${target7}`,
    ...targetLines,
    ...formatUpgradeChangesetLine(result.upgradeChangeset),
    ...formatChangesetsSection(result.changesets),
    ...formatAddedFallowIgnorePatternsSection(result.addedFallowIgnorePatterns),
    ...(result.changesets.length > 0 ? [""] : []),
    ...formatRows(result.rows),
    ...formatSharedMerges(result.sharedMerges),
    ...formatDependencyChanges(
      result.dependencyChanges,
      result.dependencyChangesNotice,
    ),
    ...formatTemplateCopyDiffs(result.templateCopyChanges),
  ];
  if (result.conflicts.length > 0) {
    const rowByPath = new Map(result.rows.map((row) => [row.path, row]));
    lines.push(
      "",
      `Conflicts (${result.conflicts.length}): ${result.conflicts.join(", ")}`,
    );
    for (const path of result.conflicts) {
      const keyLines = formatKeyConflictLines(
        rowByPath.get(path)?.keyConflicts,
        "    ",
      );
      if (keyLines.length > 0) {
        lines.push(`  ${path}`, ...keyLines);
      }
    }
  }
  lines.push(...formatPlanNoticeSections(result));
  if (result.pinMoveNotice !== undefined) {
    lines.push("", result.pinMoveNotice);
  }
  if (failedBranchLines.length > 0) {
    lines.push("", ...failedBranchLines);
  }
  return `${lines.join("\n")}\n`;
}

const MAX_DISPLAYED_GATE_PROBLEMS = 50;

function formatWorktreeDiscardLines(
  worktree: string | undefined,
  repository: string,
  targetCommit: string,
): string[] {
  if (worktree === undefined || worktree === "") {
    return [];
  }
  const target7 = targetCommit.slice(0, 7);
  return [
    "To save any edits in this locked worktree and remove it instead of resuming, run:",
    `  ${formatTemplateUpgradeCommand("recover", repository, target7)}`,
  ];
}

function formatCommitCommandLines(
  result: TemplateUpgradeApplyResult,
): string[] {
  if (result.commitCommand === undefined) {
    return [];
  }
  const prepare =
    result.recordedHitsCommand === undefined
      ? ["  bun install"]
      : [
          `  ${result.recordedHitsCommand}`,
          "That command records every Fallow hit again, not only the identity apply's own step refreshes; revert any recorded-hits entry it adds or widens, since a pull request whose recorded hits grow is refused.",
        ];
  return [
    "To commit by hand instead, run in that worktree:",
    ...prepare,
    "Then stage by path every changed file (the resolved files, bun.lock, recorded-hits/* and any changeset you add) until git status is clean, and run:",
    `  ${result.commitCommand}`,
    "That commit keeps the upgrade's full message, Fallow skip list included. Rerun the same upgrade apply command afterwards to create the branch.",
  ];
}

function formatConflictApply(
  result: TemplateUpgradeApplyResult,
  repository: string,
  headerDetails: readonly string[],
  notices: readonly string[],
): string {
  const worktree = result.worktree ?? "";
  const isResolving = result.status === "resolution-in-progress";
  const header = isResolving
    ? `Template upgrade: resolution in progress in ${worktree}`
    : `Template upgrade: ${result.conflicts.length} conflicted file(s) in ${worktree}`;
  const instruction = isResolving
    ? "Finish resolving conflict markers in that worktree, then rerun the same upgrade apply command."
    : "Resolve the conflicts in that worktree, then rerun the same upgrade apply command.";
  const rowByPath = new Map(result.rows.map((row) => [row.path, row]));
  const lines = [
    header,
    ...headerDetails,
    ...result.conflicts.flatMap((path) => [
      `  ${path}`,
      ...formatKeyConflictLines(rowByPath.get(path)?.keyConflicts, "    "),
    ]),
    ...notices,
    instruction,
    ...formatCommitCommandLines(result),
    ...formatWorktreeDiscardLines(
      result.worktree,
      repository,
      result.targetCommit,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

function formatGateAdoptionApply(
  result: TemplateUpgradeApplyResult,
  repository: string,
  headerDetails: readonly string[],
  notices: readonly string[],
): string {
  const worktree = result.worktree ?? "";
  const problems = result.gateProblems ?? [];
  const changedFiles = result.gateFiles ?? [];
  const shown = problems.slice(0, MAX_DISPLAYED_GATE_PROBLEMS);
  const remaining = problems.length - shown.length;
  const gateSummary =
    changedFiles.length === 0
      ? `Gate: ${result.gate ?? "check"} (${problems.length} existing problem(s))`
      : `Gate: ${result.gate ?? "check"} (${problems.length} existing problem(s) after changing ${changedFiles.join(", ")})`;
  const lines = [
    `Template upgrade: existing code needs gate adoption in ${worktree}`,
    ...headerDetails,
    "",
    gateSummary,
    ...shown.map(
      (problem) => `  - [${problem.code}] ${problem.path}: ${problem.message}`,
    ),
    ...(remaining > 0 ? [`  ... and ${remaining} more problem(s)`] : []),
    ...notices,
    ...(result.gateRepair === undefined
      ? []
      : [`Repair: ${result.gateRepair}`]),
    ...formatWorktreeDiscardLines(
      result.worktree,
      repository,
      result.targetCommit,
    ),
  ];
  return `${lines.join("\n")}\n`;
}

function formatCheckCommandFailureApply(
  result: TemplateUpgradeApplyResult,
  repository: string,
  headerDetails: readonly string[],
  notices: readonly string[],
): string {
  const lines = [
    `Template upgrade: ${result.failedStep ?? "check"} failed in ${result.worktree ?? ""}`,
    ...headerDetails,
  ];
  if (
    result.checkCommandOutput !== undefined &&
    result.checkCommandOutput !== ""
  ) {
    lines.push(
      formatCheckFailureSummary({ output: result.checkCommandOutput }),
    );
  }
  const repairLine =
    result.failedStep === LOCK_COMMAND
      ? `Repair: run ${LOCK_COMMAND} in that worktree to inspect the error, then rerun the same upgrade apply command.`
      : result.failedStep === "bun install"
        ? "Repair the failure in that worktree, then rerun the same upgrade apply command."
        : `Repair the failure in that worktree, then rerun the same upgrade apply command. If the failure predates the upgrade, confirm against base main (git -C ${formatCommandPath(repository)} checkout main && bun run check) or rerun with --no-check.`;
  lines.push(
    ...notices,
    ...(result.checkTimedOut === true
      ? []
      : [
          repairLine,
          ...formatWorktreeDiscardLines(
            result.worktree,
            repository,
            result.targetCommit,
          ),
        ]),
  );
  return `${lines.join("\n")}\n`;
}

export function formatApply(
  result: TemplateUpgradeApplyResult,
  repository: string,
): string {
  const base7 = result.baseCommit.slice(0, 7);
  const target7 = result.targetCommit.slice(0, 7);
  const targetLines = formatTargetCommitLines(result);
  const stepLines = formatApplySteps(result.steps);
  const changesetLines = formatChangesetsSection(result.changesets);
  const ignorePatternLines = formatAddedFallowIgnorePatternsSection(
    result.addedFallowIgnorePatterns,
  );
  const pinNotice = formatPinMoveNoticeLines(result.pinMoveNotice);
  const failedBranchLines = formatFailedBranchLines(
    repository,
    result.failedBranches,
  );
  const headerDetails = [
    ...targetLines,
    ...stepLines,
    ...changesetLines,
    ...ignorePatternLines,
  ];
  if (result.status === "up-to-date") {
    return `${[`Template upgrade: up-to-date at ${target7}`, ...targetLines, ...stepLines, ...pinNotice, ...failedBranchLines].join("\n")}\n`;
  }
  if (result.status === "already-done") {
    const extraLines = [
      ...headerDetails,
      ...pinNotice,
      ...(result.leftoverWorktreeNotice === undefined
        ? []
        : [result.leftoverWorktreeNotice]),
      ...failedBranchLines,
    ];
    return `${[`Template upgrade: already-done on branch ${result.branch}`, ...extraLines].join("\n")}\n`;
  }
  const notices = [
    ...pinNotice,
    ...formatTemplateCopyNotice(
      result.templateCopyChanges,
      result.targetCommit,
    ),
    ...failedBranchLines,
  ];
  if (result.status === "applied") {
    return `${[`Template upgrade: created branch ${result.branch} (${base7} -> ${target7})`, ...headerDetails, ...notices].join("\n")}\n`;
  }
  if (
    result.status === "conflicts" ||
    result.status === "resolution-in-progress"
  ) {
    return formatConflictApply(result, repository, headerDetails, notices);
  }
  if (result.status === "gate-adoption-required") {
    return formatGateAdoptionApply(result, repository, headerDetails, notices);
  }
  return formatCheckCommandFailureApply(
    result,
    repository,
    headerDetails,
    notices,
  );
}

export function formatRecover(result: TemplateUpgradeRecoverResult): string {
  return `${[
    `Template upgrade recover: removed ${result.worktree}`,
    `Target commit: ${result.targetCommit}`,
    `Branch: ${result.branch}`,
    `Commit: ${result.commit}`,
    `Patch: ${result.patchPath}`,
    `Rerun: ${result.rerunCommand}`,
  ].join("\n")}\n`;
}
