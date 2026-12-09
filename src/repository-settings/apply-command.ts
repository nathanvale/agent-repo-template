import type { StateCapability } from "agent-cli-kernel";
import { changing } from "agent-cli-kernel";
import type {
  stateAddon,
  TransactionResult,
} from "agent-cli-kernel/addons/state";
import { noChange, rootOption } from "../shared/command-words.ts";
import {
  applyIdentity,
  applyStations,
  completed,
  targetBindingsForCause,
  unresolvedRepair,
} from "./apply-causes.ts";
import {
  fixturesOption,
  formatRefusalMessage,
  inspectRefusalCause,
  repairFlagsFromInput,
  repoOption,
  resolveCommandInput,
} from "./command.ts";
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
  formatRepairTargetFlags,
  formatRepairCommand,
  type RepairTargetFlags,
} from "./settings-refusal.ts";

type ApplyEffect = "repository-settings.apply";
type ApplyState = ReturnType<typeof stateAddon>;
type ApplyTransaction = TransactionResult<ApplyEffect>;
type RanProof = Extract<ApplyTransaction, { readonly kind: "ran" }>["proof"];

async function runApplyTransaction(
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
          );
          readBackOutcome = readBack;
          return readBack.ok && readBack.plan.differences.length === 0;
        },
      );
    },
  );
  return { tx, writeFailure, readBackOutcome };
}

function coordinationCause(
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

function classifyFailureOutcome(
  repoKey: string,
  proof: RanProof,
  writeFailure: SettingsRefusal | undefined,
  readBackOutcome: PlanOutcome | undefined,
  repairFlags: RepairTargetFlags,
) {
  if (
    writeFailure === undefined &&
    proof.transactionState === "unknown" &&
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
  if (proof.transactionState === "partially-completed") {
    const prefix =
      writeFailure !== undefined
        ? formatRefusalMessage(writeFailure, repairFlags)
        : `Repository settings apply stopped partially on ${repoKey}.`;
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_PARTIAL" as const,
      message: `${prefix} Repair: ${formatRepairTargetFlags(unresolvedRepair, repairFlags)}`,
    };
  }
  if (proof.transactionState === "unknown") {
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

function completedSuccessMessage(repoKey: string, plan: SettingsPlan): string {
  return plan.differences.length === 0
    ? `No settings differences on ${repoKey}; nothing changed.`
    : `Applied ${String(plan.differences.length)} setting change(s) to ${repoKey} and verified read-back with 0 remaining differences.`;
}

async function prepareApply(
  input: {
    readonly "--root"?: string | undefined;
    readonly "--repo"?: string | undefined;
    readonly "--fixtures"?: string | undefined;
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
  const applyCommand = formatRepairCommand(
    "bun run repo-settings apply",
    repairFlags,
  );
  const planned = await planRepositorySettings(root, seam, slug);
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

export function repoSettingsApplyCommand(
  state: ReturnType<typeof stateAddon>,
  seamOverride?: SettingsSeam,
) {
  return changing({
    identity: applyIdentity,
    route: ["repo-settings", "apply"],
    summary:
      "Apply the planned GitHub settings changes, then read back and verify.",
    input: {
      arguments: [],
      options: [rootOption, repoOption, fixturesOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    effectClass: "external",
    effects: ["repository-settings.apply"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_REPOSITORY_SETTINGS_APPLY_HELD",
    unresolvedCaseCause: "DOMAIN_REPOSITORY_SETTINGS_APPLY_UNRESOLVED",
    stations: [...applyStations],
    run: async (input, context) => {
      const prepared = await prepareApply(input, seamOverride);
      if (!prepared.ok) {
        return context.result(
          { commandIdentity: applyIdentity, causeCode: prepared.causeCode },
          {
            message: prepared.message,
            data: null,
            effects: noChange,
            ...(prepared.bindings === undefined
              ? {}
              : { bindings: prepared.bindings }),
          },
        );
      }

      const { root, slug, seam, planned, repoKey, repairFlags, applyCommand } =
        prepared;
      const handoffBindings = { repo: repoKey, root };
      const { tx, writeFailure, readBackOutcome } = await runApplyTransaction(
        state,
        context.state,
        seam,
        slug,
        planned,
        applyCommand,
      );

      if (tx.kind !== "ran") {
        return context.result(
          {
            commandIdentity: applyIdentity,
            causeCode: coordinationCause(tx.kind),
          },
          {
            message: `Repository settings apply could not acquire state coordination (${tx.kind}). Repair: ${formatRepairTargetFlags(unresolvedRepair, repairFlags)}`,
            data: null,
            effects: noChange,
            bindings: handoffBindings,
          },
        );
      }

      if (tx.proof.transactionState === "completed" && readBackOutcome?.ok) {
        return context.result(
          { commandIdentity: applyIdentity, causeCode: completed },
          {
            message: completedSuccessMessage(repoKey, planned.plan),
            data: {
              repo: repoKey,
              applied: planned.plan.differences.length,
              warnings: [...readBackOutcome.plan.warnings],
            },
            transaction: tx.proof,
          },
        );
      }

      const failure = classifyFailureOutcome(
        repoKey,
        tx.proof,
        writeFailure,
        readBackOutcome,
        repairFlags,
      );
      if (failure !== undefined) {
        return context.result(
          { commandIdentity: applyIdentity, causeCode: failure.causeCode },
          {
            message: failure.message,
            data: null,
            transaction: tx.proof,
            bindings: handoffBindings,
          },
        );
      }

      return context.result(
        {
          commandIdentity: applyIdentity,
          causeCode: "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
        },
        {
          message:
            writeFailure !== undefined
              ? formatRefusalMessage(writeFailure, repairFlags)
              : `Repository settings apply failed before changing ${repoKey}. Repair: rerun ${applyCommand}.`,
          data: null,
          effects: noChange,
          bindings: handoffBindings,
        },
      );
    },
  });
}
