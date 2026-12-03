import type { commonCauses, StateCapability } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
import type {
  stateAddon,
  TransactionResult,
} from "agent-cli-kernel/addons/state";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import { pendingStep } from "../state-home.ts";
import {
  fixturesOption,
  formatRefusalMessage,
  inspectRefusalCause,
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

type ApplyEffect = "repository-settings.apply";
type ApplyState = ReturnType<typeof stateAddon>;
type ApplyTransaction = TransactionResult<ApplyEffect>;
type RanProof = Extract<ApplyTransaction, { readonly kind: "ran" }>["proof"];

const completed = "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;
const applyIdentity = "bun-typescript-template.repo-settings.apply";
const inspectIdentity = "bun-typescript-template.repo-settings";

const unresolvedRepair =
  "Run bun run pending to inspect unfinished state cases, check the repository settings on GitHub with bun run repo-settings --plan, and wait for a qualified close before reapplying.";

function applyRefusalFields(
  trigger: string,
  repair: string,
  observable: string,
) {
  return {
    ...readOnlyDefaults,
    commandIdentity: applyIdentity,
    trigger,
    guidance: { next: { kind: "instruction", text: repair } },
    repairAction: `Repair: ${repair}`,
    independentObservable: observable,
  } as const;
}

function handoffFields(
  trigger: string,
  reason: string,
  repair: string,
  observable: string,
) {
  return {
    ...readOnlyDefaults,
    commandIdentity: applyIdentity,
    trigger,
    repairAction: `Repair: ${repair}`,
    guidance: {
      handoff: {
        owner: "operator",
        reason,
        inspect: [
          pendingStep,
          {
            kind: "command",
            command: inspectIdentity,
            args: [
              "--plan",
              "--repo",
              "{binding.repo}",
              "--root",
              "{binding.root}",
            ],
          },
          { kind: "instruction", text: repair },
        ],
      },
    },
    independentObservable: observable,
  } as const;
}

async function runApplyTransaction(
  state: ApplyState,
  stateContext: StateCapability<ApplyEffect>,
  seam: SettingsSeam,
  slug: RepositoryTarget,
  planned: Extract<PlanOutcome, { readonly ok: true }>,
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
): string {
  if (writeFailure !== undefined) {
    if (readBackOutcome !== undefined && !readBackOutcome.ok) {
      return `${writeFailure.message} Read-back also failed: ${readBackOutcome.message} Repair: ${writeFailure.repair}`;
    }
    if (
      readBackOutcome?.ok === true &&
      readBackOutcome.plan.differences.length > 0
    ) {
      const remainingText = readBackOutcome.plan.differences
        .map(formatDriftLine)
        .join("; ");
      return `${writeFailure.message} Read-back found ${String(readBackOutcome.plan.differences.length)} remaining difference(s): ${remainingText}. Repair: ${writeFailure.repair}`;
    }
    return formatRefusalMessage(writeFailure);
  }
  if (readBackOutcome !== undefined && !readBackOutcome.ok)
    return formatRefusalMessage(readBackOutcome);
  return `Repository settings apply could not confirm the final state on ${repoKey}. Repair: ${unresolvedRepair}`;
}

function classifyFailureOutcome(
  repoKey: string,
  proof: RanProof,
  writeFailure: SettingsRefusal | undefined,
  readBackOutcome: PlanOutcome | undefined,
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
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH" as const,
      message: `Settings read-back after apply still found ${String(readBackOutcome.plan.differences.length)} difference(s): ${remainingText}. Repair: inspect the repository settings on GitHub to see why the write did not stick, then rerun bun run repo-settings --plan.`,
    };
  }
  if (proof.transactionState === "partially-completed") {
    const prefix =
      writeFailure !== undefined
        ? formatRefusalMessage(writeFailure)
        : `Repository settings apply stopped partially on ${repoKey}.`;
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_PARTIAL" as const,
      message: `${prefix} Repair: ${unresolvedRepair}`,
    };
  }
  if (proof.transactionState === "unknown") {
    return {
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_UNKNOWN" as const,
      message: unknownFailureDetail(repoKey, writeFailure, readBackOutcome),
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
    };
  }
  const { root, slug, seam } = target;
  const planned = await planRepositorySettings(root, seam, slug);
  if (!planned.ok) {
    return {
      ok: false as const,
      causeCode: inspectRefusalCause[planned.kind],
      message: formatRefusalMessage(planned),
    };
  }
  const repoKey = `${slug.repositoryOwner}/${slug.name}`;
  if (!planned.plan.admin) {
    return {
      ok: false as const,
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN" as const,
      message: `Account lacks admin permission on ${repoKey}; no settings were changed. Repair: sign in as an account with admin on ${repoKey}, then rerun bun run repo-settings apply.`,
    };
  }
  return { ok: true as const, root, slug, seam, planned, repoKey };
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
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: applyIdentity,
        causeCode: completed,
        trigger: "Settings changes were applied and verified by read-back.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable: `${applyIdentity}:completed`,
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "gh is not signed in or credentials were refused.",
          "run gh auth login, then rerun bun run repo-settings apply.",
          `${applyIdentity}:not-authenticated`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "The signed-in account lacks admin permission on the repository.",
          "sign in as an account with admin on the repository, then rerun bun run repo-settings apply.",
          `${applyIdentity}:not-admin`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "The repository is a private repository on a GitHub plan without rulesets.",
          "upgrade to GitHub Pro, Team or Enterprise, or make the repository public.",
          `${applyIdentity}:plan-limit`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_PLAN_LIMIT",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "More than one repository ruleset shares the configured ruleset name.",
          "remove or rename the duplicate rulesets, then rerun bun run repo-settings apply.",
          `${applyIdentity}:duplicate-ruleset`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "The token cannot read one or more required repository settings fields.",
          "sign in with admin or Contents read permission, then rerun bun run repo-settings apply.",
          `${applyIdentity}:unreadable-field`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "Repository merge methods disagree with the ruleset's allowed merge methods.",
          "align merge methods in repository-settings.json, then rerun bun run repo-settings apply.",
          `${applyIdentity}:merge-conflict`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "Reading rule suites returned HTTP 403.",
          "ask a repository admin to inspect rule suites or grant read access.",
          `${applyIdentity}:rule-suites-forbidden`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_RULE_SUITES_FORBIDDEN",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "repository-settings.json or .github/workflows/ci.yml is missing or invalid.",
          "restore repository-settings.json and .github/workflows/ci.yml, then rerun bun run repo-settings apply.",
          `${applyIdentity}:invalid-definition`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "No GitHub owner/name could be resolved from --repo, origin, or repository.json.",
          "pass --repo owner/name or configure a GitHub origin remote.",
          `${applyIdentity}:repository-unknown`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
      }),
      station(cliCauses, {
        ...applyRefusalFields(
          "A GitHub API request returned an unexpected error before writing.",
          "resolve the GitHub API error and rerun bun run repo-settings apply.",
          `${applyIdentity}:api-failed`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
      }),
      station(cliCauses, {
        ...handoffFields(
          "Another repo-settings apply transaction holds the lock for this repository.",
          "Another repository settings apply is running for this repository.",
          "Wait for the running apply to finish, then inspect with bun run repo-settings --plan.",
          `${applyIdentity}:held`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_HELD",
      }),
      station(cliCauses, {
        ...handoffFields(
          "An earlier repo-settings apply for this repository did not finish cleanly.",
          "An earlier repository settings apply left an unresolved case.",
          unresolvedRepair,
          `${applyIdentity}:unresolved`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_UNRESOLVED",
      }),
      station(cliCauses, {
        ...handoffFields(
          "The state coordination store could not be opened for repo-settings apply.",
          "The state journal is unavailable or unreadable.",
          unresolvedRepair,
          `${applyIdentity}:state-unavailable`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_STATE_UNAVAILABLE",
      }),
      station(cliCauses, {
        ...handoffFields(
          "Settings read-back after apply still showed differences.",
          "GitHub settings did not match repository-settings.json after apply.",
          "Inspect the repository settings on GitHub and rerun bun run repo-settings --plan.",
          `${applyIdentity}:readback-mismatch`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH",
      }),
      station(cliCauses, {
        ...handoffFields(
          "Some repository settings writes confirmed while others did not start.",
          "Repository settings apply stopped with partial changes.",
          unresolvedRepair,
          `${applyIdentity}:partial`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_PARTIAL",
      }),
      station(cliCauses, {
        ...handoffFields(
          "Repository settings apply started writing and could not confirm the final state.",
          "Repository settings apply ended with unconfirmed remote state.",
          unresolvedRepair,
          `${applyIdentity}:unknown`,
        ),
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_UNKNOWN",
      }),
    ],
    run: async (input, context) => {
      const prepared = await prepareApply(input, seamOverride);
      if (!prepared.ok) {
        return context.result(
          { commandIdentity: applyIdentity, causeCode: prepared.causeCode },
          { message: prepared.message, data: null, effects: noChange },
        );
      }

      const { root, slug, seam, planned, repoKey } = prepared;
      const handoffBindings = { repo: repoKey, root };
      const { tx, writeFailure, readBackOutcome } = await runApplyTransaction(
        state,
        context.state,
        seam,
        slug,
        planned,
      );

      if (tx.kind !== "ran") {
        return context.result(
          {
            commandIdentity: applyIdentity,
            causeCode: coordinationCause(tx.kind),
          },
          {
            message: `Repository settings apply could not acquire state coordination (${tx.kind}). Repair: ${unresolvedRepair}`,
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
              ? formatRefusalMessage(writeFailure)
              : `Repository settings apply failed before changing ${repoKey}. Repair: rerun bun run repo-settings apply.`,
          data: null,
          effects: noChange,
        },
      );
    },
  });
}
