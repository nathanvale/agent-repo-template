import { existsSync } from "node:fs";
import { join } from "node:path";
import type { StateCapability } from "agent-cli-kernel";
import {
  succeeded,
  targetBindingsForCause,
  unresolvedRepair,
} from "./apply-causes.ts";
import {
  type ApplyEffect,
  type ApplyState,
  type ApplyTransaction,
  classifyFailureOutcome,
  completedApplyMessage,
  prepareApply,
  runApplyTransaction,
  stateCause,
} from "./apply-run.ts";
import {
  formatRefusalMessage,
  inspectRefusalCause,
  repairFlagsFromInput,
  resolveCommandInput,
  type ResolvedCommandInput,
} from "./command-input.ts";
import {
  commandSeam,
  originRepositoryTarget,
  type RepositoryTarget,
  type SettingsSeam,
} from "./github-seam.ts";
import { unmanagedLabelsNote, withLabelRemoval } from "./labels.ts";
import { planRepositorySettings, readRuleSuites } from "./settings-apply.ts";
import { SETTINGS_DEFINITION_FILE } from "./settings-definition.ts";
import { formatDriftLine, type SettingsDrift } from "./settings-drift.ts";
import {
  formatRepairCommand,
  formatRepairTargetFlags,
  type RepairTargetFlags,
} from "./settings-refusal.ts";
import { HOSTED_CHECK_WORKFLOW_FILE } from "./workflow-checks.ts";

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

export async function repositorySettingsDriftChecks(
  root: string,
  options: SettingsDriftOptions = {},
): Promise<readonly SettingsDriftCheck[]> {
  if (
    !existsSync(join(root, SETTINGS_DEFINITION_FILE)) ||
    !existsSync(join(root, HOSTED_CHECK_WORKFLOW_FILE))
  )
    return [];

  const slug = options.slug ?? originRepositoryTarget(root);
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

export const repoOption = {
  name: "--repo",
  aliases: [],
  summary:
    "GitHub repository in owner/name form (defaults to the origin remote or repository.json).",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 4096,
    choices: null,
    pattern: null,
  },
} as const;

export const fixturesOption = {
  name: "--fixtures",
  aliases: [],
  summary:
    "Path to a recorded GitHub API fixture JSON file (offline test seam).",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 4096,
    choices: null,
    pattern: null,
  },
} as const;

function serialiseDifferences(differences: readonly SettingsDrift[]) {
  return differences.map((diff) => ({
    area: diff.area,
    field: diff.field,
    current: JSON.stringify(diff.current),
    wanted: JSON.stringify(diff.wanted),
  }));
}

function buildExplainOutcome(
  slug: { readonly repositoryOwner: string; readonly name: string },
  explained: Awaited<ReturnType<typeof readRuleSuites>>,
  repairFlags: RepairTargetFlags,
) {
  if (!explained.ok) {
    return {
      causeCode: inspectRefusalCause[explained.kind],
      message: formatRefusalMessage(explained, repairFlags),
      data: null,
    };
  }
  const summaryLines = explained.suites.flatMap((suite) =>
    suite.evaluations.map(
      (item) =>
        `suite ${String(suite.id)} ref=${suite.ref} ruleset=${item.rulesetName} rule=${item.ruleType} result=${item.result}`,
    ),
  );
  const message =
    summaryLines.length === 0
      ? `No failed rule suites found on ${slug.repositoryOwner}/${slug.name}.`
      : `Failed rule suites on ${slug.repositoryOwner}/${slug.name}: ${summaryLines.join("; ")}`;
  return {
    causeCode: succeeded,
    message,
    data: {
      repo: `${slug.repositoryOwner}/${slug.name}`,
      suites: explained.suites.map((suite) => ({
        id: suite.id,
        ref: suite.ref,
        actor: suite.actor,
        result: suite.result,
        evaluations: suite.evaluations.map((item) => ({ ...item })),
      })),
    },
  } as const;
}

function buildPlanOutcome(
  slug: { readonly repositoryOwner: string; readonly name: string },
  planned: Awaited<ReturnType<typeof planRepositorySettings>>,
  repairFlags: RepairTargetFlags,
) {
  if (!planned.ok) {
    return {
      causeCode: inspectRefusalCause[planned.kind],
      message: formatRefusalMessage(planned, repairFlags),
      data: null,
    };
  }
  const { plan } = planned;
  const checklistNote =
    plan.manualChecklist.length === 0
      ? ""
      : ` Manual checklist: ${plan.manualChecklist.join(" ")}`;
  const warningsNote =
    plan.warnings.length === 0 ? "" : ` Warnings: ${plan.warnings.join(" ")}`;
  const keptNote =
    plan.unmanagedLabels.length === 0
      ? ""
      : ` ${unmanagedLabelsNote(plan.unmanagedLabels)}`;
  const data = {
    repo: `${slug.repositoryOwner}/${slug.name}`,
    rulesetAction: plan.rulesetAction,
    differences: serialiseDifferences(plan.differences),
    warnings: [...plan.warnings],
    unmanagedLabels: [...plan.unmanagedLabels],
    manualChecklist: [...plan.manualChecklist],
  };
  if (plan.differences.length === 0) {
    return {
      causeCode: succeeded,
      message: `No settings differences on ${slug.repositoryOwner}/${slug.name}.${warningsNote}${keptNote}${checklistNote}`,
      data,
    } as const;
  }
  const diffLines = plan.differences.map(formatDriftLine).join("; ");
  const applyCommand = withLabelRemoval(
    formatRepairCommand("bun run repo-settings apply", repairFlags),
    planned.options.removeUnmanagedLabels,
  );
  return {
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT" as const,
    message: `Found ${String(plan.differences.length)} setting difference(s) on ${slug.repositoryOwner}/${slug.name}: ${diffLines}.${warningsNote}${keptNote}${checklistNote} Repair: run ${applyCommand} with the owner's approval.`,
    data,
  };
}

export type RepoSettingsInspectOutcome =
  | {
      readonly causeCode:
        | Extract<ResolvedCommandInput, { readonly ok: false }>["causeCode"]
        | (typeof inspectRefusalCause)[keyof typeof inspectRefusalCause];
      readonly message: string;
      readonly data: null;
      readonly bindings:
        | { readonly repo: string; readonly root: string }
        | undefined;
    }
  | {
      readonly causeCode: typeof succeeded;
      readonly message: string;
      readonly data:
        | Extract<
            ReturnType<typeof buildExplainOutcome>,
            { readonly causeCode: typeof succeeded }
          >["data"]
        | Extract<
            ReturnType<typeof buildPlanOutcome>,
            { readonly causeCode: typeof succeeded }
          >["data"];
      readonly bindings: undefined;
    }
  | {
      readonly causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT";
      readonly message: string;
      readonly data: Extract<
        ReturnType<typeof buildPlanOutcome>,
        { readonly causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT" }
      >["data"];
      readonly bindings: { readonly repo: string; readonly root: string };
    };

export type RepoSettingsApplyOutcome =
  | {
      readonly kind: "unchanged";
      readonly causeCode:
        | Extract<
            Awaited<ReturnType<typeof prepareApply>>,
            { readonly ok: false }
          >["causeCode"]
        | ReturnType<typeof stateCause>
        | "DOMAIN_REPOSITORY_SETTINGS_API_FAILED";
      readonly message: string;
      readonly bindings?: { readonly repo: string; readonly root: string };
    }
  | {
      readonly kind: "completed";
      readonly message: string;
      readonly data: {
        readonly repo: string;
        readonly applied: number;
        readonly warnings: string[];
      };
      readonly transaction: Extract<
        Extract<ApplyTransaction, { readonly kind: "ran" }>["proof"],
        { readonly transactionState: "completed" }
      >;
    }
  | {
      readonly kind: "transaction-failed";
      readonly causeCode: NonNullable<
        ReturnType<typeof classifyFailureOutcome>
      >["causeCode"];
      readonly message: string;
      readonly transaction: Extract<
        ApplyTransaction,
        { readonly kind: "ran" }
      >["proof"];
      readonly bindings: { readonly repo: string; readonly root: string };
    };

export async function executeRepoSettingsInspect(
  input: {
    readonly "--explain"?: boolean | undefined;
    readonly "--root"?: string | undefined;
    readonly "--repo"?: string | undefined;
    readonly "--fixtures"?: string | undefined;
    readonly "--allow-remove-unmanaged-labels"?: boolean | undefined;
  },
  seamOverride?: SettingsSeam,
): Promise<RepoSettingsInspectOutcome> {
  const target = resolveCommandInput(input, seamOverride);
  if (!target.ok) {
    return {
      causeCode: target.causeCode,
      message: target.message,
      data: null,
      bindings: target.bindings,
    } as const;
  }
  const { root, slug, seam } = target;
  const targetBindings = {
    repo: `${slug.repositoryOwner}/${slug.name}`,
    root,
  };
  const repairFlags = repairFlagsFromInput(input);
  if (input["--explain"] === true) {
    const outcome = buildExplainOutcome(
      slug,
      await readRuleSuites(seam, slug),
      repairFlags,
    );
    if (outcome.causeCode === succeeded)
      return {
        causeCode: succeeded,
        message: outcome.message,
        data: outcome.data,
        bindings: undefined,
      } as const;
    return {
      causeCode: outcome.causeCode,
      message: outcome.message,
      data: null,
      bindings: targetBindingsForCause(outcome.causeCode, targetBindings)
        .bindings,
    } as const;
  }
  const outcome = buildPlanOutcome(
    slug,
    await planRepositorySettings(root, seam, slug, {
      removeUnmanagedLabels: input["--allow-remove-unmanaged-labels"],
    }),
    repairFlags,
  );
  if (outcome.causeCode === succeeded)
    return {
      causeCode: succeeded,
      message: outcome.message,
      data: outcome.data,
      bindings: undefined,
    } as const;
  if (outcome.causeCode === "DOMAIN_REPOSITORY_SETTINGS_DRIFT")
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT" as const,
      message: outcome.message,
      data: outcome.data,
      bindings: targetBindings,
    } as const;
  return {
    causeCode: outcome.causeCode,
    message: outcome.message,
    data: null,
    bindings: targetBindingsForCause(outcome.causeCode, targetBindings)
      .bindings,
  } as const;
}

export async function executeRepoSettingsApply(
  state: ApplyState,
  stateContext: StateCapability<ApplyEffect>,
  input: {
    readonly "--root"?: string | undefined;
    readonly "--repo"?: string | undefined;
    readonly "--fixtures"?: string | undefined;
    readonly "--allow-remove-unmanaged-rules"?: boolean | undefined;
    readonly "--allow-remove-unmanaged-labels"?: boolean | undefined;
  },
  seamOverride?: SettingsSeam,
): Promise<RepoSettingsApplyOutcome> {
  const prepared = await prepareApply(input, seamOverride);
  if (!prepared.ok) {
    return {
      kind: "unchanged" as const,
      causeCode: prepared.causeCode,
      message: prepared.message,
      ...(prepared.bindings === undefined
        ? {}
        : { bindings: prepared.bindings }),
    };
  }

  const { root, slug, seam, planned, repoKey, repairFlags, applyCommand } =
    prepared;
  const handoffBindings = { repo: repoKey, root };
  const { tx, writeFailure, readBackOutcome } = await runApplyTransaction(
    state,
    stateContext,
    seam,
    slug,
    planned,
    applyCommand,
  );

  if (tx.kind !== "ran") {
    return {
      kind: "unchanged" as const,
      causeCode: stateCause(tx.kind),
      message: `Repository settings apply could not acquire state coordination (${tx.kind}). Repair: ${formatRepairTargetFlags(unresolvedRepair, repairFlags)}`,
      bindings: handoffBindings,
    };
  }

  if (tx.proof.transactionState === "completed" && readBackOutcome?.ok) {
    return {
      kind: "completed" as const,
      message: completedApplyMessage(repoKey, planned.plan),
      data: {
        repo: repoKey,
        applied: planned.plan.differences.length,
        warnings: [...readBackOutcome.plan.warnings],
      },
      transaction: tx.proof,
    };
  }

  const failure = classifyFailureOutcome(
    repoKey,
    tx.proof,
    writeFailure,
    readBackOutcome,
    repairFlags,
  );
  if (failure !== undefined) {
    return {
      kind: "transaction-failed" as const,
      causeCode: failure.causeCode,
      message: failure.message,
      transaction: tx.proof,
      bindings: handoffBindings,
    };
  }

  return {
    kind: "unchanged" as const,
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_API_FAILED" as const,
    message:
      writeFailure !== undefined
        ? formatRefusalMessage(writeFailure, repairFlags)
        : `Repository settings apply failed before changing ${repoKey}. Repair: rerun ${applyCommand}.`,
    bindings: handoffBindings,
  };
}
