import { resolve } from "node:path";
import { command } from "agent-cli-kernel";
import type { cliCauses } from "../shared/causes.ts";
import { noChange, rootOption } from "../shared/command-words.ts";
import { checkoutRoot } from "../shared/programs.ts";
import {
  inspectIdentity as identity,
  inspectStations,
  succeeded,
  targetBindingsForCause,
} from "./apply-causes.ts";
import { fileFixtureSeam } from "./github-fixture-seam.ts";
import {
  commandSeam,
  resolveRepositoryTarget,
  type SettingsSeam,
} from "./github-seam.ts";
import {
  readRuleSuites,
  planRepositorySettings,
  type SettingsRefusal,
  type SettingsRefusalKind,
} from "./settings-apply.ts";
import { formatDriftLine, type SettingsDrift } from "./settings-drift.ts";
import {
  formatRepairTargetFlags,
  formatRepairCommand,
  type RepairTargetFlags,
} from "./settings-refusal.ts";

export const inspectRefusalCause = {
  "not-authenticated": "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
  "not-admin": "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
  "plan-limit": "DOMAIN_REPOSITORY_SETTINGS_PLAN_LIMIT",
  "duplicate-ruleset": "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
  "unreadable-field": "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
  "merge-method-conflict": "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
  "readback-mismatch": "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
  "rule-suites-forbidden": "DOMAIN_REPOSITORY_SETTINGS_RULE_SUITES_FORBIDDEN",
  "invalid-definition": "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
  "api-failed": "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
} as const satisfies Record<SettingsRefusalKind, keyof typeof cliCauses>;

const planOption = {
  name: "--plan",
  aliases: [],
  summary:
    "Compare live GitHub settings with repository-settings.json without writing.",
  required: false,
  repeatable: false,
  value: null,
} as const;

const explainOption = {
  name: "--explain",
  aliases: [],
  summary:
    "Print recent failed rule-suite evaluations explaining refused pushes or merges.",
  required: false,
  repeatable: false,
  value: null,
} as const;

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

export function repairFlagsFromInput(input: {
  readonly "--root"?: string | undefined;
  readonly "--repo"?: string | undefined;
  readonly "--fixtures"?: string | undefined;
}): RepairTargetFlags {
  return {
    repo: input["--repo"],
    root: input["--root"],
    fixtures: input["--fixtures"],
  };
}

export function formatRefusalMessage(
  refusal: SettingsRefusal,
  repairFlags?: RepairTargetFlags,
): string {
  const repair = formatRepairTargetFlags(refusal.repair, repairFlags);
  return `${refusal.message} Repair: ${repair}`;
}

export type ResolvedCommandInput =
  | {
      readonly ok: true;
      readonly root: string;
      readonly slug: {
        readonly repositoryOwner: string;
        readonly name: string;
      };
      readonly seam: SettingsSeam;
    }
  | {
      readonly ok: false;
      readonly causeCode:
        | "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN"
        | "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION";
      readonly message: string;
      readonly bindings?: { readonly repo: string; readonly root: string };
    };

export function resolveCommandInput(
  input: {
    readonly "--root"?: string | undefined;
    readonly "--repo"?: string | undefined;
    readonly "--fixtures"?: string | undefined;
  },
  seamOverride?: SettingsSeam,
): ResolvedCommandInput {
  const root = resolve(input["--root"] ?? checkoutRoot);
  const slug = resolveRepositoryTarget(root, input["--repo"]);
  if (slug === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
      message:
        "Cannot determine GitHub repository owner/name. Repair: pass --repo owner/name or set a GitHub origin remote.",
    };
  if (seamOverride !== undefined)
    return { ok: true, root, slug, seam: seamOverride };
  if (input["--fixtures"] !== undefined) {
    const fixturePath = resolve(input["--fixtures"]);
    try {
      return { ok: true, root, slug, seam: fileFixtureSeam(fixturePath) };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
        message: `Cannot load fixtures from ${fixturePath}: ${detail}. Repair: pass a readable JSON file to --fixtures.`,
        bindings: {
          repo: `${slug.repositoryOwner}/${slug.name}`,
          root,
        },
      };
    }
  }
  return { ok: true, root, slug, seam: commandSeam(root) };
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
  const data = {
    repo: `${slug.repositoryOwner}/${slug.name}`,
    rulesetAction: plan.rulesetAction,
    differences: serialiseDifferences(plan.differences),
    warnings: [...plan.warnings],
    manualChecklist: [...plan.manualChecklist],
  };
  if (plan.differences.length === 0) {
    return {
      causeCode: succeeded,
      message: `No settings differences on ${slug.repositoryOwner}/${slug.name}.${warningsNote}${checklistNote}`,
      data,
    } as const;
  }
  const diffLines = plan.differences.map(formatDriftLine).join("; ");
  const applyCommand = formatRepairCommand(
    "bun run repo-settings apply",
    repairFlags,
  );
  return {
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT" as const,
    message: `Found ${String(plan.differences.length)} setting difference(s) on ${slug.repositoryOwner}/${slug.name}: ${diffLines}.${warningsNote}${checklistNote} Repair: run ${applyCommand} with the owner's approval.`,
    data,
  };
}

export function repoSettingsCommand(seamOverride?: SettingsSeam) {
  return command({
    identity,
    route: ["repo-settings"],
    summary:
      "Plan or explain a repository's GitHub settings and default-branch ruleset from repository-settings.json.",
    input: {
      arguments: [],
      options: [
        planOption,
        explainOption,
        rootOption,
        repoOption,
        fixturesOption,
      ],
      constraints: [{ kind: "exclusive", members: ["--plan", "--explain"] }],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [...inspectStations],
    run: async (input, context) => {
      const target = resolveCommandInput(input, seamOverride);
      if (!target.ok) {
        return context.result(
          {
            commandIdentity: identity,
            causeCode: target.causeCode,
          },
          {
            message: target.message,
            data: null,
            effects: noChange,
            ...(target.bindings === undefined
              ? {}
              : { bindings: target.bindings }),
          },
        );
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
        if (outcome.causeCode === succeeded) {
          return context.result(
            { commandIdentity: identity, causeCode: succeeded },
            { message: outcome.message, data: outcome.data, effects: noChange },
          );
        }
        return context.result(
          { commandIdentity: identity, causeCode: outcome.causeCode },
          {
            message: outcome.message,
            data: null,
            effects: noChange,
            ...targetBindingsForCause(outcome.causeCode, targetBindings),
          },
        );
      }

      const outcome = buildPlanOutcome(
        slug,
        await planRepositorySettings(root, seam, slug),
        repairFlags,
      );
      if (outcome.causeCode === succeeded) {
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          { message: outcome.message, data: outcome.data, effects: noChange },
        );
      }
      if (outcome.causeCode === "DOMAIN_REPOSITORY_SETTINGS_DRIFT") {
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT",
          },
          {
            message: outcome.message,
            data: outcome.data,
            effects: noChange,
            bindings: targetBindings,
          },
        );
      }
      return context.result(
        { commandIdentity: identity, causeCode: outcome.causeCode },
        {
          message: outcome.message,
          data: null,
          effects: noChange,
          ...targetBindingsForCause(outcome.causeCode, targetBindings),
        },
      );
    },
  });
}
