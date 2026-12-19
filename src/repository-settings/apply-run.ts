import type { StateCapability } from "agent-cli-kernel";
import { withLabelRemoval } from "./labels.ts";
import type {
  stateAddon,
  TransactionResult,
} from "agent-cli-kernel/addons/state";
import {
  applyIdentity,
  targetBindingsForCause,
  unresolvedRepair,
} from "./apply-causes.ts";
import {
  formatRefusalMessage,
  inspectRefusalCause,
  repairFlagsFromInput,
  resolveCommandInput,
} from "./command-input.ts";
import type { RepositoryTarget, SettingsSeam } from "./github-seam.ts";
import {
  applySettingsPlan,
  type PlanOutcome,
  planRepositorySettings,
  type SettingsRefusal,
  verifySettingsReadBack,
} from "./settings-apply.ts";
import { formatDriftLine, type SettingsPlan } from "./settings-drift.ts";
import {
  formatRepairCommand,
  formatRepairTargetFlags,
  type RepairTargetFlags,
  unknownRulesetRulesRefusal,
} from "./settings-refusal.ts";

export type ApplyEffect = "repository-settings.apply";
export type ApplyState = ReturnType<typeof stateAddon>;
export type ApplyTransaction = TransactionResult<ApplyEffect>;

export async function runApplyTransaction(
  state: ApplyState,
  stateContext: StateCapability<ApplyEffect>,
  seam: SettingsSeam,
  slug: RepositoryTarget,
  planned: Extract<PlanOutcome, { readonly ok: true }>,
  applyCommand: string,
): Promise<{
  readonly tx: ApplyTransaction;
  readonly writeFailure: SettingsRefusal | undefined;
  readonly readBackOutcome: PlanOutcome | undefined;
}> {
  const repoKey = `${slug.repositoryOwner}/${slug.name}`;
  const coordinationKey = repoKey.toLowerCase();
  let writeFailure: SettingsRefusal | undefined;
  let readBackOutcome: PlanOutcome | undefined;

  const tx = await state.transaction(
    stateContext,
    {
      command: applyIdentity,
      scope: { resources: [{ resource: "repository", key: coordinationKey }] },
      facts: { repo: repoKey },
      supersedeUnresolved: true,
    },
    async (transaction) => {
      await transaction.record(
        "repository-settings.apply",
        async () => {
          if (planned.plan.differences.length === 0) return;
          const failure = await applySettingsPlan(
            seam,
            slug,
            planned.definition,
            planned.plan,
            applyCommand,
          );
          if (failure !== undefined) {
            writeFailure = failure;
            readBackOutcome = await verifySettingsReadBack(
              seam,
              slug,
              planned.definition,
              planned.checkContexts,
              planned.options,
            );
            throw new Error(failure.message);
          }
        },
        async () => {
          const readBack = await verifySettingsReadBack(
            seam,
            slug,
            planned.definition,
            planned.checkContexts,
            planned.options,
          );
          readBackOutcome = readBack;
          return readBack.ok && readBack.plan.differences.length === 0;
        },
      );
    },
  );
  return { tx, writeFailure, readBackOutcome };
}

export function stateCause(
  kind: Exclude<ApplyTransaction["kind"], "ran">,
):
  | "DOMAIN_REPOSITORY_SETTINGS_APPLY_HELD"
  | "DOMAIN_REPOSITORY_SETTINGS_APPLY_UNRESOLVED"
  | "DOMAIN_REPOSITORY_SETTINGS_STATE_UNAVAILABLE" {
  if (kind === "held-lock") return "DOMAIN_REPOSITORY_SETTINGS_APPLY_HELD";
  if (kind === "unresolved-case")
    return "DOMAIN_REPOSITORY_SETTINGS_APPLY_UNRESOLVED";
  return "DOMAIN_REPOSITORY_SETTINGS_STATE_UNAVAILABLE";
}

function unknownFailureDetail(
  repoKey: string,
  writeFailure: SettingsRefusal | undefined,
  readBackOutcome: PlanOutcome | undefined,
  repairFlags: RepairTargetFlags,
): string {
  if (writeFailure !== undefined) {
    const repair = formatRepairTargetFlags(writeFailure.repair, repairFlags);
    if (readBackOutcome !== undefined && !readBackOutcome.ok) {
      return `${writeFailure.message} Read-back also failed: ${readBackOutcome.message} Repair: ${repair}`;
    }
    if (
      readBackOutcome?.ok === true &&
      readBackOutcome.plan.differences.length > 0
    ) {
      const remainingText = readBackOutcome.plan.differences
        .map(formatDriftLine)
        .join("; ");
      return `${writeFailure.message} Read-back found ${String(readBackOutcome.plan.differences.length)} remaining difference(s): ${remainingText}. Repair: ${repair}`;
    }
    return formatRefusalMessage(writeFailure, repairFlags);
  }
  if (readBackOutcome !== undefined && !readBackOutcome.ok)
    return formatRefusalMessage(readBackOutcome, repairFlags);
  return `Repository settings apply could not confirm the final state on ${repoKey}. Repair: ${formatRepairTargetFlags(unresolvedRepair, repairFlags)}`;
}

export function classifyFailureOutcome(
  repoKey: string,
  transaction: Extract<ApplyTransaction, { readonly kind: "ran" }>["proof"],
  writeFailure: SettingsRefusal | undefined,
  readBackOutcome: PlanOutcome | undefined,
  repairFlags: RepairTargetFlags,
) {
  if (
    writeFailure === undefined &&
    transaction.transactionState === "unknown" &&
    readBackOutcome?.ok === true &&
    readBackOutcome.plan.differences.length > 0
  ) {
    const remainingText = readBackOutcome.plan.differences
      .map(formatDriftLine)
      .join("; ");
    const planCommand = formatRepairCommand(
      "bun run repo-settings --plan",
      repairFlags,
    );
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH" as const,
      message: `Settings read-back after apply still found ${String(readBackOutcome.plan.differences.length)} difference(s): ${remainingText}. Repair: inspect the repository settings on GitHub to see why the write did not stick, then rerun ${planCommand}.`,
    };
  }
  if (transaction.transactionState === "partially-completed") {
    const prefix =
      writeFailure !== undefined
        ? formatRefusalMessage(writeFailure, repairFlags)
        : `Repository settings apply stopped partially on ${repoKey}.`;
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_PARTIAL" as const,
      message: `${prefix} Repair: ${formatRepairTargetFlags(unresolvedRepair, repairFlags)}`,
    };
  }
  if (transaction.transactionState === "unknown") {
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_UNKNOWN" as const,
      message: unknownFailureDetail(
        repoKey,
        writeFailure,
        readBackOutcome,
        repairFlags,
      ),
    };
  }
  return undefined;
}

export function completedApplyMessage(
  repoKey: string,
  plan: SettingsPlan,
): string {
  return plan.differences.length === 0
    ? `No settings differences on ${repoKey}; nothing changed.`
    : `Applied ${String(plan.differences.length)} setting change(s) to ${repoKey} and verified read-back with 0 remaining differences.`;
}

export async function prepareApply(
  input: {
    readonly "--root"?: string | undefined;
    readonly "--repo"?: string | undefined;
    readonly "--fixtures"?: string | undefined;
    readonly "--allow-remove-unmanaged-rules"?: boolean | undefined;
    readonly "--allow-remove-unmanaged-labels"?: boolean | undefined;
  },
  seamOverride: SettingsSeam | undefined,
) {
  const target = resolveCommandInput(input, seamOverride);
  if (!target.ok) {
    return {
      ok: false as const,
      causeCode: target.causeCode,
      message: target.message,
      ...(target.bindings === undefined ? {} : { bindings: target.bindings }),
    };
  }
  const { root, slug, seam } = target;
  const repoKey = `${slug.repositoryOwner}/${slug.name}`;
  const targetBindings = { repo: repoKey, root };
  const repairFlags = repairFlagsFromInput(input);
  const applyCommand = withLabelRemoval(
    formatRepairCommand("bun run repo-settings apply", repairFlags),
    input["--allow-remove-unmanaged-labels"],
  );
  const planned = await planRepositorySettings(root, seam, slug, {
    removeUnmanagedLabels: input["--allow-remove-unmanaged-labels"],
  });
  if (!planned.ok) {
    const causeCode = inspectRefusalCause[planned.kind];
    return {
      ok: false as const,
      causeCode,
      message: formatRefusalMessage(planned, repairFlags),
      ...targetBindingsForCause(causeCode, targetBindings),
    };
  }
  if (!planned.plan.admin) {
    return {
      ok: false as const,
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN" as const,
      message: `Account lacks admin permission on ${repoKey}; no settings were changed. Repair: sign in as an account with admin on ${repoKey}, then rerun ${applyCommand}.`,
      bindings: targetBindings,
    };
  }
  if (
    planned.plan.unmanagedRuleTypes.length > 0 &&
    input["--allow-remove-unmanaged-rules"] !== true
  ) {
    const unmanaged = unknownRulesetRulesRefusal(
      slug,
      planned.plan.unmanagedRuleTypes,
      applyCommand,
    );
    return {
      ok: false as const,
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_UNMANAGED_RULES" as const,
      message: formatRefusalMessage(unmanaged, repairFlags),
      bindings: targetBindings,
    };
  }
  return {
    ok: true as const,
    root,
    slug,
    seam,
    planned,
    repoKey,
    repairFlags,
    applyCommand,
  };
}
