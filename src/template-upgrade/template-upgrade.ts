import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { MiseAdapter } from "../../scripts/mise-adapter.ts";
import type { TemplateChangesetEntry } from "../shared/changesets.ts";
import { RUNTIME_FAILURE_REPAIR, writeCliError } from "../shared/cli-error.ts";
import { CHANGESET_FOLDER } from "../shared/recipe.ts";
import {
  type RepositoryChangesetOptions,
  type TemplateUpgradeChangesetPlan,
  writeChangesetFile as writeChangesetText,
  writeRepositoryChangeset as runChangesetAdd,
} from "./changesets/changeset-write.ts";
import { collectAddedEntries, listTreeAt } from "./changesets/changesets.ts";
import { parseTemplateUpgradeArgs, TEMPLATE_UPGRADE_HELP } from "./command.ts";
import { templateUpgradeCommitCommand as commitCommand } from "./commit-message.ts";
import {
  classifyTemplateUpgradeGateFailure as classifyGateFailure,
  type TemplateUpgradeGateFailureInput,
  type TemplateUpgradeGateProblem,
  type TemplateUpgradeGateResult,
} from "./gates/gates.ts";
import { formatApply, formatPlan, formatRecover } from "./format-report.ts";
import { bunInstallArgs } from "./merge/json-format.ts";
import {
  type JsonMergeResult,
  type PackageDependencyChange,
  tryMergeJsonText,
} from "./merge/json-merge.ts";
import {
  mergeTemplateUpgradeTrees as mergeTrees,
  type TemplateUpgradeRow,
} from "./merge/merge.ts";
import type { Layout } from "../shared/layout.ts";
import { formatCommandPath as commandPath, type ProcessEnvMap } from "./git.ts";
import {
  checkLimitRefusal,
  readTemplateUpgradeCheckLimitSeconds,
  resolveTemplateUpgradeInputs,
  type TemplateUpgradeInputs,
} from "./inputs.ts";
import { spawnRefusalOf } from "../shared/permission-refusal.ts";
import { assertMainCheckoutWorktree } from "./main-checkout.ts";
import type { TemplateUpgradePlanResult } from "./report.ts";
import { templateUpgradeRecover } from "./recover/recover.ts";
import { refusalDocsUrl, runEntry } from "../../scripts/refusal-entry.ts";
import {
  formatMovedPathReadersSection as formatMovedPaths,
  type TemplateUpgradeMovedPathReader,
} from "./moved-paths.ts";
import { commitTemplateUpgradeWorktree as commitWorktree } from "./worktree-commit.ts";

const TEMPLATE_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

export interface TemplateUpgradeRuntime {
  readonly templateRoot?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly installLimitMilliseconds?: number;
  readonly mise?: MiseAdapter | undefined;
}

export function readRepositoryChangesets(
  repositoryRoot: string,
  fromCommit: string,
  toCommit: string,
  env: ProcessEnvMap = process.env,
): readonly TemplateChangesetEntry[] | undefined {
  const targetChangesets = listTreeAt(
    repositoryRoot,
    toCommit,
    CHANGESET_FOLDER,
    env,
  );
  if (targetChangesets.size === 0) {
    return undefined;
  }
  const baseChangesets = listTreeAt(
    repositoryRoot,
    fromCommit,
    CHANGESET_FOLDER,
    env,
  );
  return collectAddedEntries({
    repositoryRoot,
    baseChangesets,
    targetChangesets,
    baseLegacyStems: new Set<string>(),
    env,
  });
}

export async function writeChangesetFile(
  options: RepositoryChangesetOptions,
): Promise<TemplateUpgradeChangesetPlan | undefined> {
  return await writeChangesetText(options);
}

export async function addRepositoryChangeset(
  options: RepositoryChangesetOptions,
): Promise<
  (TemplateUpgradeChangesetPlan & { readonly createdPath?: string }) | undefined
> {
  return await runChangesetAdd(options);
}

export function classifyTemplateUpgradeGateFailure(
  options: TemplateUpgradeGateFailureInput & {
    readonly predatedProblems?: readonly TemplateUpgradeGateProblem[];
  },
): TemplateUpgradeGateResult | undefined {
  return classifyGateFailure(options);
}

export function mergeTemplateUpgradeJson(
  oursText: string,
  baseText: string,
  nextText: string,
  relativePath: string,
): JsonMergeResult | undefined {
  return tryMergeJsonText(oursText, baseText, nextText, relativePath);
}

export function mergeTemplateUpgradeTrees(
  folders: {
    readonly oldFolder: string;
    readonly newFolder: string;
    readonly targetFolder: string;
  },
  layout: Layout,
): Promise<readonly TemplateUpgradeRow[]> {
  const { oldFolder, newFolder, targetFolder } = folders;
  return mergeTrees(
    oldFolder,
    newFolder,
    targetFolder,
    process.env,
    new Set(),
    new Map(),
    layout,
  );
}

export function templateUpgradeInstallArguments(
  worktree: string,
  dependencyChanges: readonly PackageDependencyChange[],
): readonly string[] {
  return bunInstallArgs(worktree, dependencyChanges);
}

export function templateUpgradeCheckLimitSeconds(
  packageFields: ReadonlyMap<string, unknown>,
): number {
  return readTemplateUpgradeCheckLimitSeconds(packageFields);
}

export function templateUpgradeCheckLimitRefusal(
  label: string,
  limitSeconds: number,
): string {
  return checkLimitRefusal(label, limitSeconds);
}

export function templateUpgradeCommitCommand(
  worktree: string,
  messageFile: string,
  addedFallowIgnorePatterns: readonly string[],
): string {
  return commitCommand(worktree, messageFile, addedFallowIgnorePatterns);
}

export function commitTemplateUpgradeWorktree(
  options: Parameters<typeof commitWorktree>[0],
): Promise<string> {
  return commitWorktree(options);
}

export function formatCommandPath(value: string): string {
  return commandPath(value);
}

export function formatMovedPathReadersSection(
  movedPathReaders: readonly TemplateUpgradeMovedPathReader[] | undefined,
): string[] {
  return formatMovedPaths(movedPathReaders);
}

export async function templateUpgradePlan(
  inputs: TemplateUpgradeInputs,
  env: ProcessEnvMap = process.env,
  mise?: MiseAdapter,
): Promise<TemplateUpgradePlanResult> {
  const { planTemplateUpgrade } = await import("./plan.ts");
  return await planTemplateUpgrade(inputs, env, mise);
}

export async function main(
  argv: readonly string[],
  runtime: TemplateUpgradeRuntime = {},
): Promise<number> {
  const json = argv.includes("--json");
  try {
    const options = parseTemplateUpgradeArgs(argv);
    if (options === "help") {
      process.stdout.write(TEMPLATE_UPGRADE_HELP);
      return 0;
    }
    const env = runtime.env ?? process.env;
    const templateRoot = runtime.templateRoot ?? TEMPLATE_ROOT;
    if (options.action === "recover") {
      const result = await templateUpgradeRecover({
        templateRoot,
        repository: options.repository,
        targetRef: options.targetRef,
        env,
      });
      process.stdout.write(
        options.json ? `${JSON.stringify(result)}\n` : formatRecover(result),
      );
      return 0;
    }
    const inputs = resolveTemplateUpgradeInputs({
      templateRoot,
      repository: options.repository,
      targetRef: options.targetRef,
      env,
      installLimitMilliseconds: runtime.installLimitMilliseconds,
    });
    if (options.action === "plan") {
      const result = await templateUpgradePlan(inputs, env, runtime.mise);
      process.stdout.write(
        options.json
          ? `${JSON.stringify(result)}\n`
          : formatPlan(result, inputs.repository),
      );
      return 0;
    }
    assertMainCheckoutWorktree({ repository: inputs.repository, env });
    const { templateUpgradeApply } = await import("./apply.ts");
    const execution = await templateUpgradeApply(inputs, {
      skipCheckCommand: options.skipCheckCommand,
      env,
      mise: runtime.mise,
    });
    const { findUpgradeFailedBranchReport } = await import("./plan.ts");
    const failedBranches =
      execution.exitCode === 0
        ? findUpgradeFailedBranchReport(inputs, env)
        : undefined;
    const applyResult =
      failedBranches !== undefined && failedBranches.total > 0
        ? Object.freeze({ ...execution.result, failedBranches })
        : execution.result;
    process.stdout.write(
      options.json
        ? `${JSON.stringify(applyResult)}\n`
        : formatApply(applyResult, inputs.repository),
    );
    return execution.exitCode;
  } catch (error) {
    return writeCliError(spawnRefusalOf(error) ?? error, json);
  }
}

if (import.meta.main)
  await runEntry(
    {
      check: "upgrade",
      repair: RUNTIME_FAILURE_REPAIR,
      docs: refusalDocsUrl({ page: "template-upgrade" }),
    },
    () => main(process.argv.slice(2)),
  );
