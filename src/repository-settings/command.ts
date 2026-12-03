import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import { checkoutRoot } from "../programs.ts";
import {
  fileFixtureSeam,
  commandSeam,
  resolveRepositoryTarget,
  type SettingsSeam,
} from "./github-seam.ts";
import {
  applyRepositorySettings,
  readRuleSuites,
  planRepositorySettings,
  type SettingsRefusal,
  type SettingsRefusalKind,
} from "./settings-apply.ts";
import { formatDriftLine, type SettingsDrift } from "./settings-drift.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.repo-settings";

const refusalCause = {
  "not-authenticated": "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
  "not-admin": "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
  "plan-limit": "DOMAIN_REPOSITORY_SETTINGS_PLAN_LIMIT",
  "duplicate-ruleset": "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
  "unreadable-field": "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
  "merge-method-conflict": "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
  "readback-mismatch": "DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH",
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

const applyOption = {
  name: "--apply",
  aliases: [],
  summary:
    "Apply the planned GitHub settings changes, then read back and verify.",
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

const repoOption = {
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

const fixturesOption = {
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

function refusalStation(
  causeCode:
    | (typeof refusalCause)[SettingsRefusalKind]
    | "DOMAIN_REPOSITORY_SETTINGS_DRIFT"
    | "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
  trigger: string,
  repair: string,
  observable: string,
) {
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode,
    trigger,
    guidance: { next: { kind: "instruction", text: repair } },
    repairAction: `Repair: ${repair}`,
    independentObservable: observable,
  });
}

function serialiseDifferences(differences: readonly SettingsDrift[]) {
  return differences.map((diff) => ({
    area: diff.area,
    field: diff.field,
    current: JSON.stringify(diff.current),
    wanted: JSON.stringify(diff.wanted),
  }));
}

function formatRefusalMessage(refusal: SettingsRefusal): string {
  return `${refusal.message} Repair: ${refusal.repair}`;
}

function buildExplainOutcome(
  slug: { readonly repositoryOwner: string; readonly name: string },
  explained: Awaited<ReturnType<typeof readRuleSuites>>,
) {
  if (!explained.ok) {
    return {
      causeCode: refusalCause[explained.kind],
      message: formatRefusalMessage(explained),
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
    causeCode: "SUCCESS_UNCHANGED" as const,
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
  };
}

function buildPlanOutcome(
  slug: { readonly repositoryOwner: string; readonly name: string },
  planned: Awaited<ReturnType<typeof planRepositorySettings>>,
) {
  if (!planned.ok) {
    return {
      causeCode: refusalCause[planned.kind],
      message: formatRefusalMessage(planned),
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
      causeCode: "SUCCESS_UNCHANGED" as const,
      message: `No settings differences on ${slug.repositoryOwner}/${slug.name}.${warningsNote}${checklistNote}`,
      data,
    };
  }
  const diffLines = plan.differences.map(formatDriftLine).join("; ");
  return {
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT" as const,
    message: `Found ${String(plan.differences.length)} setting difference(s) on ${slug.repositoryOwner}/${slug.name}: ${diffLines}.${warningsNote}${checklistNote} Repair: run bun run repo-settings --apply with the owner's approval.`,
    data,
  };
}

function buildApplyOutcome(
  slug: { readonly repositoryOwner: string; readonly name: string },
  applied: Awaited<ReturnType<typeof applyRepositorySettings>>,
) {
  if (!applied.ok) {
    const causeCode = refusalCause[applied.kind];
    if (causeCode === "DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH") {
      return {
        causeCode,
        message: formatRefusalMessage(applied),
        data: {
          repo: `${slug.repositoryOwner}/${slug.name}`,
          remaining: serialiseDifferences(applied.remaining ?? []),
        },
      };
    }
    return {
      causeCode,
      message: formatRefusalMessage(applied),
      data: null,
    };
  }
  const message =
    applied.applied === 0
      ? `No settings differences on ${slug.repositoryOwner}/${slug.name}; nothing changed.`
      : `Applied ${String(applied.applied)} setting change(s) to ${slug.repositoryOwner}/${slug.name} and verified read-back with 0 remaining differences.`;
  return {
    causeCode: "SUCCESS_UNCHANGED" as const,
    message,
    data: {
      repo: `${slug.repositoryOwner}/${slug.name}`,
      applied: applied.applied,
      warnings: [...applied.plan.warnings],
    },
  };
}

export function repoSettingsCommand(seamOverride?: SettingsSeam) {
  return command({
    identity,
    route: ["repo-settings"],
    summary:
      "Plan, apply, or explain a repository's GitHub settings and default-branch ruleset from repository-settings.json.",
    input: {
      arguments: [],
      options: [
        planOption,
        applyOption,
        explainOption,
        rootOption,
        repoOption,
        fixturesOption,
      ],
      constraints: [
        { kind: "exclusive", members: ["--plan", "--apply", "--explain"] },
      ],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: succeeded,
        trigger:
          "Settings match the definition, apply completed with clean read-back, or explain succeeded.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable: `${identity}:ok`,
      }),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_DRIFT",
        "One or more live GitHub settings differ from repository-settings.json.",
        "run bun run repo-settings --apply with the owner's approval.",
        `${identity}:drift`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
        "gh is not signed in or credentials were refused.",
        "run gh auth login, then rerun bun run repo-settings.",
        `${identity}:not-authenticated`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
        "The signed-in account lacks admin permission on the repository.",
        "sign in as an account with admin on the repository, then rerun bun run repo-settings --apply.",
        `${identity}:not-admin`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_PLAN_LIMIT",
        "The repository is a private repository on a GitHub plan without rulesets.",
        "upgrade to GitHub Pro, Team or Enterprise, or make the repository public.",
        `${identity}:plan-limit`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
        "More than one repository ruleset shares the configured ruleset name.",
        "remove or rename the duplicate rulesets, then rerun bun run repo-settings.",
        `${identity}:duplicate-ruleset`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
        "The token cannot read one or more required repository settings fields.",
        "sign in with admin or Contents read permission, then rerun bun run repo-settings.",
        `${identity}:unreadable-field`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
        "Repository merge methods disagree with the ruleset's allowed merge methods.",
        "align merge methods in repository-settings.json, then rerun bun run repo-settings.",
        `${identity}:merge-conflict`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH",
        "Settings read-back after apply still showed differences.",
        "inspect the repository settings on GitHub and rerun bun run repo-settings --plan.",
        `${identity}:readback-mismatch`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_RULE_SUITES_FORBIDDEN",
        "Reading rule suites returned HTTP 403.",
        "ask a repository admin to inspect rule suites or grant read access.",
        `${identity}:rule-suites-forbidden`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
        "repository-settings.json or .github/workflows/ci.yml is missing or invalid.",
        "restore repository-settings.json and .github/workflows/ci.yml, then rerun bun run repo-settings.",
        `${identity}:invalid-definition`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
        "No GitHub owner/name could be resolved from --repo, origin, or repository.json.",
        "pass --repo owner/name or configure a GitHub origin remote.",
        `${identity}:repository-unknown`,
      ),
      refusalStation(
        "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
        "A GitHub API request returned an unexpected error.",
        "resolve the GitHub API error and rerun bun run repo-settings.",
        `${identity}:api-failed`,
      ),
    ],
    run: async (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const slug = resolveRepositoryTarget(root, input["--repo"]);
      if (slug === undefined) {
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
          },
          {
            message:
              "Cannot determine GitHub repository owner/name. Repair: pass --repo owner/name or set a GitHub origin remote.",
            data: null,
            effects: noChange,
          },
        );
      }

      const seam =
        seamOverride ??
        (input["--fixtures"] !== undefined
          ? fileFixtureSeam(resolve(input["--fixtures"]))
          : commandSeam(root));

      const mode =
        input["--apply"] === true
          ? "apply"
          : input["--explain"] === true
            ? "explain"
            : "plan";

      if (mode === "explain") {
        const outcome = buildExplainOutcome(
          slug,
          await readRuleSuites(seam, slug),
        );
        return context.result(
          { commandIdentity: identity, causeCode: outcome.causeCode },
          { message: outcome.message, data: outcome.data, effects: noChange },
        );
      }

      if (mode === "apply") {
        const outcome = buildApplyOutcome(
          slug,
          await applyRepositorySettings(root, seam, slug),
        );
        return context.result(
          { commandIdentity: identity, causeCode: outcome.causeCode },
          { message: outcome.message, data: outcome.data, effects: noChange },
        );
      }

      const outcome = buildPlanOutcome(
        slug,
        await planRepositorySettings(root, seam, slug),
      );
      return context.result(
        { commandIdentity: identity, causeCode: outcome.causeCode },
        { message: outcome.message, data: outcome.data, effects: noChange },
      );
    },
  });
}
