import type { LOCK_COMMAND } from "../../scripts/mise-adapter.ts";
import type { TemplateUpgradeChangesetPlan } from "./changesets/changeset-write.ts";
import type { TemplateChangesetEntry } from "../shared/changesets.ts";
import type { FailedBranchReport } from "../shared/failed-branch-report.ts";
import { HOSTED_CHECK_WORKFLOW_FILE } from "../repository-settings/workflow-checks.ts";
import {
  findHostedCheckMissingSteps,
  HOSTED_CHECK_MISSING_STEP_REPAIR,
  HOSTED_CHECK_RUN_SUMMARY,
} from "./hosted-check.ts";
import type {
  CompilerDiagnosticPath,
  TemplateUpgradeGateName,
  TemplateUpgradeGateProblem,
} from "./gates/gates.ts";
import type { TemplateUpgradeInputs } from "./inputs.ts";
import type { PackageDependencyChange } from "./merge/json-merge.ts";
import type {
  TemplateUpgradeCopyChange,
  TemplateUpgradeRow,
} from "./merge/merge.ts";
import {
  formatMovedPathReadersSection,
  type TemplateUpgradeMovedPathReader,
} from "./moved-paths.ts";

const SCHEMA_VERSION = 1;

export type TemplateUpgradeStepOutcome = "passed" | "failed" | "skipped";

export type TemplateUpgradeStepCommand =
  | "bun install"
  | "bun run check"
  | "biome format --write"
  | "fallow audit"
  | typeof LOCK_COMMAND
  | `bun run ${string}`;

export interface TemplateUpgradeApplyStep {
  readonly command: TemplateUpgradeStepCommand;
  readonly ran: boolean;
  readonly outcome: TemplateUpgradeStepOutcome;
  readonly reason?: string;
}

export interface TemplateUpgradePlanRefusal {
  readonly message: string;
  readonly repair: string;
}

export interface TemplateUpgradePlanResult {
  readonly schemaVersion: 1;
  readonly action: "plan";
  readonly status: "up-to-date" | "planned" | "conflicts";
  readonly baseCommit: string;
  readonly targetCommit: string;
  readonly rows: readonly TemplateUpgradeRow[];
  readonly conflicts: readonly string[];
  readonly sharedMerges: readonly string[];
  readonly dependencyChanges: readonly PackageDependencyChange[];
  readonly dependencyChangesNotice?: string;
  readonly templateCopyChanges: readonly TemplateUpgradeCopyChange[];
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly addedFallowIgnorePatterns?: readonly string[];
  readonly predictedRefusals?: readonly TemplateUpgradePlanRefusal[];
  readonly movedPathReaders?: readonly TemplateUpgradeMovedPathReader[];
  readonly hostedCheckMissingSteps?: readonly string[];
  readonly upgradeChangeset?: TemplateUpgradeChangesetPlan;
  readonly pinMoveNotice?: string;
  readonly templateHeadNotice?: string;
  readonly repositoryHeadNotice?: string;
  readonly failedBranches?: FailedBranchReport;
}

export interface TemplateUpgradeApplyResult {
  readonly schemaVersion: 1;
  readonly action: "apply";
  readonly status:
    | "up-to-date"
    | "already-done"
    | "applied"
    | "conflicts"
    | "resolution-in-progress"
    | "gate-adoption-required"
    | "check-failed";
  readonly baseCommit: string;
  readonly targetCommit: string;
  readonly branch: string;
  readonly commit?: string;
  readonly worktree?: string;
  readonly rows: readonly TemplateUpgradeRow[];
  readonly conflicts: readonly string[];
  readonly dependencyChanges: readonly PackageDependencyChange[];
  readonly dependencyChangesNotice?: string;
  readonly templateCopyChanges: readonly TemplateUpgradeCopyChange[];
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly addedFallowIgnorePatterns?: readonly string[];
  readonly steps: readonly TemplateUpgradeApplyStep[];
  readonly pinMoveNotice?: string;
  readonly templateHeadNotice?: string;
  readonly repositoryHeadNotice?: string;
  readonly leftoverWorktreeNotice?: string;
  readonly commitMessageFile?: string;
  readonly commitCommand?: string;
  readonly recordedHitsCommand?: string;
  readonly failedStep?: string;
  readonly checkCommandOutput?: string;
  readonly checkTimedOut?: true;
  readonly gate?: TemplateUpgradeGateName;
  readonly gateFiles?: readonly string[];
  readonly gateProblems?: readonly TemplateUpgradeGateProblem[];
  readonly gateRepair?: string;
  readonly gateDiagnosticPath?: CompilerDiagnosticPath;
  readonly failedBranches?: FailedBranchReport;
}

export interface TemplateUpgradeRecoverResult {
  readonly schemaVersion: 1;
  readonly action: "recover";
  readonly status: "recovered";
  readonly targetCommit: string;
  readonly worktree: string;
  readonly branch: string;
  readonly commit: string;
  readonly patchPath: string;
  readonly rerunCommand: string;
}

export interface TemplateUpgradeRecoverReportOptions {
  readonly targetCommit: string;
  readonly worktree: string;
  readonly branch: string;
  readonly commit: string;
  readonly patchPath: string;
  readonly rerunCommand: string;
}

export interface TemplateUpgradeApplyRun {
  readonly result: TemplateUpgradeApplyResult;
  readonly exitCode: number;
}

export interface TemplateUpgradeApplyReportOptions
  extends Pick<
    TemplateUpgradeApplyResult,
    | "commitMessageFile"
    | "commitCommand"
    | "recordedHitsCommand"
    | "failedStep"
    | "checkCommandOutput"
    | "checkTimedOut"
    | "gate"
    | "gateFiles"
    | "gateProblems"
    | "gateRepair"
    | "gateDiagnosticPath"
    | "failedBranches"
  > {
  readonly exitCode: number;
  readonly inputs: TemplateUpgradeInputs;
  readonly branch: string;
  readonly status: TemplateUpgradeApplyResult["status"];
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly addedFallowIgnorePatterns?: readonly string[];
  readonly steps: readonly TemplateUpgradeApplyStep[];
  readonly commit?: string;
  readonly worktree?: string;
  readonly leftoverWorktreeNotice?: string;
  readonly rows?: readonly TemplateUpgradeRow[];
  readonly conflicts?: readonly string[];
  readonly dependencyChanges?: readonly PackageDependencyChange[];
  readonly dependencyChangesNotice?: string;
  readonly templateCopyChanges?: readonly TemplateUpgradeCopyChange[];
}

export interface TemplateUpgradePlanReportOptions {
  readonly inputs: TemplateUpgradeInputs;
  readonly status: "up-to-date" | "planned" | "conflicts";
  readonly rows: readonly TemplateUpgradeRow[];
  readonly conflicts: readonly string[];
  readonly sharedMerges: readonly string[];
  readonly dependencyChanges: readonly PackageDependencyChange[];
  readonly dependencyChangesNotice?: string;
  readonly templateCopyChanges: readonly TemplateUpgradeCopyChange[];
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly addedFallowIgnorePatterns?: readonly string[];
  readonly predictedRefusals?: readonly TemplateUpgradePlanRefusal[];
  readonly movedPathReaders?: readonly TemplateUpgradeMovedPathReader[];
  readonly packageJsonText?: string | undefined;
  readonly failedBranches?: FailedBranchReport;
  readonly upgradeChangeset?: TemplateUpgradeChangesetPlan;
}

function pinMoveNoticeFor(inputs: TemplateUpgradeInputs): string | undefined {
  if (inputs.repositoryPinnedCommit === inputs.templatePinnedCommit) {
    return undefined;
  }
  return `The template's Pin is ${inputs.templatePinnedCommit.slice(0, 7)} and yours is ${inputs.repositoryPinnedCommit.slice(0, 7)}; a Template upgrade does not move a Pin. Move yours separately if you need the template's.`;
}

export function createTemplateUpgradeApplyStep(
  command: TemplateUpgradeStepCommand,
  ran: boolean,
  outcome: TemplateUpgradeStepOutcome,
  reason?: string,
): TemplateUpgradeApplyStep {
  return Object.freeze({
    command,
    ran,
    outcome,
    ...(reason === undefined ? {} : { reason }),
  });
}

export function skipTemplateUpgradeSteps(
  reason: string,
): readonly TemplateUpgradeApplyStep[] {
  return Object.freeze([
    Object.freeze({
      command: "bun install" as const,
      ran: false,
      outcome: "skipped" as const,
      reason,
    }),
    Object.freeze({
      command: "bun run check" as const,
      ran: false,
      outcome: "skipped" as const,
      reason,
    }),
  ]);
}

export function createTemplateUpgradePlanResult(
  options: TemplateUpgradePlanReportOptions,
): TemplateUpgradePlanResult {
  const pinMoveNotice = pinMoveNoticeFor(options.inputs);
  const { templateHeadNotice, repositoryHeadNotice } = options.inputs;
  const hostedCheckMissingSteps = findHostedCheckMissingSteps({
    rows: options.rows,
    packageJsonText: options.packageJsonText,
  });
  return Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    action: "plan",
    status: options.status,
    baseCommit: options.inputs.baseCommit,
    targetCommit: options.inputs.targetCommit,
    rows: options.rows,
    conflicts: options.conflicts,
    sharedMerges: options.sharedMerges,
    dependencyChanges: options.dependencyChanges,
    ...(options.dependencyChangesNotice === undefined
      ? {}
      : { dependencyChangesNotice: options.dependencyChangesNotice }),
    templateCopyChanges: options.templateCopyChanges,
    changesets: options.changesets,
    ...(options.addedFallowIgnorePatterns === undefined ||
    options.addedFallowIgnorePatterns.length === 0
      ? {}
      : { addedFallowIgnorePatterns: options.addedFallowIgnorePatterns }),
    ...(options.predictedRefusals === undefined ||
    options.predictedRefusals.length === 0
      ? {}
      : { predictedRefusals: options.predictedRefusals }),
    ...(options.movedPathReaders === undefined ||
    options.movedPathReaders.length === 0
      ? {}
      : { movedPathReaders: options.movedPathReaders }),
    ...(hostedCheckMissingSteps.length === 0
      ? {}
      : { hostedCheckMissingSteps }),
    ...(options.upgradeChangeset === undefined
      ? {}
      : { upgradeChangeset: options.upgradeChangeset }),
    ...(pinMoveNotice === undefined ? {} : { pinMoveNotice }),
    ...(templateHeadNotice === undefined ? {} : { templateHeadNotice }),
    ...(repositoryHeadNotice === undefined ? {} : { repositoryHeadNotice }),
    ...(options.failedBranches === undefined ||
    options.failedBranches.total === 0
      ? {}
      : { failedBranches: options.failedBranches }),
  });
}

function definedApplyFields(
  options: TemplateUpgradeApplyReportOptions,
  pinMoveNotice: string | undefined,
): Partial<TemplateUpgradeApplyResult> {
  const pairs: readonly (readonly [string, unknown])[] = [
    ["commit", options.commit],
    ["worktree", options.worktree],
    ["dependencyChangesNotice", options.dependencyChangesNotice],
    ["pinMoveNotice", pinMoveNotice],
    ["templateHeadNotice", options.inputs.templateHeadNotice],
    ["repositoryHeadNotice", options.inputs.repositoryHeadNotice],
    ["leftoverWorktreeNotice", options.leftoverWorktreeNotice],
    [
      "addedFallowIgnorePatterns",
      options.addedFallowIgnorePatterns !== undefined &&
      options.addedFallowIgnorePatterns.length > 0
        ? options.addedFallowIgnorePatterns
        : undefined,
    ],
    ["commitMessageFile", options.commitMessageFile],
    ["commitCommand", options.commitCommand],
    ["recordedHitsCommand", options.recordedHitsCommand],
    ["failedStep", options.failedStep],
    ["checkCommandOutput", options.checkCommandOutput],
    ["checkTimedOut", options.checkTimedOut],
    ["gate", options.gate],
    ["gateFiles", options.gateFiles],
    ["gateProblems", options.gateProblems],
    ["gateRepair", options.gateRepair],
    ["gateDiagnosticPath", options.gateDiagnosticPath],
    [
      "failedBranches",
      options.failedBranches !== undefined && options.failedBranches.total > 0
        ? options.failedBranches
        : undefined,
    ],
  ];
  return Object.fromEntries(pairs.filter((pair) => pair[1] !== undefined));
}

export function createTemplateUpgradeApplyRun(
  options: TemplateUpgradeApplyReportOptions,
): TemplateUpgradeApplyRun {
  const pinMoveNotice = pinMoveNoticeFor(options.inputs);
  const result: TemplateUpgradeApplyResult = {
    schemaVersion: SCHEMA_VERSION,
    action: "apply",
    status: options.status,
    baseCommit: options.inputs.baseCommit,
    targetCommit: options.inputs.targetCommit,
    branch: options.branch,
    rows: options.rows ?? Object.freeze([]),
    conflicts: options.conflicts ?? Object.freeze([]),
    dependencyChanges: options.dependencyChanges ?? Object.freeze([]),
    templateCopyChanges: options.templateCopyChanges ?? Object.freeze([]),
    changesets: options.changesets,
    steps: options.steps,
    ...definedApplyFields(options, pinMoveNotice),
  };
  return { exitCode: options.exitCode, result: Object.freeze(result) };
}

function formatPlanRefusalLine(refusal: TemplateUpgradePlanRefusal): string {
  return `${refusal.message} Repair: ${refusal.repair}`;
}

function formatPlanRefusalsSection(
  refusals: readonly TemplateUpgradePlanRefusal[] | undefined,
): string[] {
  if (refusals === undefined || refusals.length === 0) {
    return [];
  }
  return [
    "",
    "Predicted refusals (apply will refuse until fixed):",
    ...refusals.map((refusal) => `  - ${formatPlanRefusalLine(refusal)}`),
  ];
}

function formatHostedCheckMissingStepsSection(
  steps: readonly string[] | undefined,
): string[] {
  if (steps === undefined || steps.length === 0) {
    return [];
  }
  return [
    "",
    "Hosted check will stop running these check steps:",
    ...steps.map(
      (step) =>
        `  - ${step}: not run by the new Hosted check (${HOSTED_CHECK_WORKFLOW_FILE} runs ${HOSTED_CHECK_RUN_SUMMARY}). Repair: ${HOSTED_CHECK_MISSING_STEP_REPAIR}`,
    ),
  ];
}

export function formatPlanNoticeSections(
  result: Pick<
    TemplateUpgradePlanResult,
    "predictedRefusals" | "hostedCheckMissingSteps" | "movedPathReaders"
  >,
): string[] {
  return [
    ...formatPlanRefusalsSection(result.predictedRefusals),
    ...formatHostedCheckMissingStepsSection(result.hostedCheckMissingSteps),
    ...formatMovedPathReadersSection(result.movedPathReaders),
  ];
}

export function createTemplateUpgradeRecoverResult(
  options: TemplateUpgradeRecoverReportOptions,
): TemplateUpgradeRecoverResult {
  return Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    action: "recover",
    status: "recovered",
    targetCommit: options.targetCommit,
    worktree: options.worktree,
    branch: options.branch,
    commit: options.commit,
    patchPath: options.patchPath,
    rerunCommand: options.rerunCommand,
  });
}
