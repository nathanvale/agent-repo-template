import type { commonCauses } from "agent-cli-kernel";
import { station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import { readOnlyDefaults } from "../shared/command-words.ts";
import { pendingStep } from "../shared/state-home.ts";

export const completed =
  "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;
export const succeeded =
  "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
export const applyIdentity = "bun-typescript-template.repo-settings.apply";
export const inspectIdentity = "bun-typescript-template.repo-settings";

export const unresolvedRepair =
  "Run bun run pending to inspect unfinished state cases, check the repository settings on GitHub with bun run repo-settings --plan, and wait for a qualified close before reapplying.";

const targetBindingArgs = [
  "--repo",
  "{binding.repo}",
  "--root",
  "{binding.root}",
] as const;

const targetBoundRefusalCauses = new Set<string>([
  "DOMAIN_REPOSITORY_SETTINGS_DRIFT",
  "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
  "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
  "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
  "DOMAIN_REPOSITORY_SETTINGS_CANDIDATE_RULESET",
  "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
  "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
  "DOMAIN_REPOSITORY_SETTINGS_UNMANAGED_RULES",
  "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
  "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
]);

export function targetBindingsForCause(
  causeCode: string,
  targetBindings: { readonly repo: string; readonly root: string },
): { readonly bindings?: { readonly repo: string; readonly root: string } } {
  return targetBoundRefusalCauses.has(causeCode)
    ? { bindings: targetBindings }
    : {};
}

function inspectRefusalFields(
  trigger: string,
  repair: string,
  observable: string,
) {
  const repairAction = `Repair: ${repair}`;
  return {
    ...readOnlyDefaults,
    commandIdentity: inspectIdentity,
    trigger,
    guidance: { next: { kind: "instruction", text: repairAction } },
    repairAction,
    independentObservable: observable,
  } as const;
}

function inspectRerunRefusalFields<TargetCommand extends string>(
  trigger: string,
  repair: string,
  observable: string,
  nextCommand: TargetCommand,
) {
  return {
    ...readOnlyDefaults,
    commandIdentity: inspectIdentity,
    trigger,
    guidance: {
      next: {
        kind: "command",
        command: nextCommand,
        args: [...targetBindingArgs],
      },
    },
    repairAction: `Repair: ${repair}`,
    independentObservable: observable,
  } as const;
}

export const inspectStations = [
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: inspectIdentity,
    causeCode: succeeded,
    trigger: "Settings match the definition or explain succeeded.",
    guidance: { next: { kind: "done" } },
    repairAction: null,
    independentObservable: `${inspectIdentity}:ok`,
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "One or more live GitHub settings differ from repository-settings.json.",
      "run the repo-settings apply command in next with the owner's approval.",
      `${inspectIdentity}:drift`,
      applyIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "gh is not signed in or credentials were refused.",
      "run gh auth login, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:not-authenticated`,
      inspectIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "The signed-in account lacks admin permission on the repository.",
      "sign in as an account with admin on the repository, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:not-admin`,
      applyIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
  }),
  station(cliCauses, {
    ...inspectRefusalFields(
      "The repository is a private repository on a GitHub plan without rulesets.",
      "upgrade to GitHub Pro, Team or Enterprise, or make the repository public.",
      `${inspectIdentity}:plan-limit`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_PLAN_LIMIT",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "More than one repository ruleset shares the configured ruleset name.",
      "remove or rename the duplicate rulesets, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:duplicate-ruleset`,
      inspectIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "No ruleset has the configured name, but a ruleset under another name has the same target and conditions.",
      "rename the candidate ruleset to the configured name so the next run updates it, or delete it, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:candidate-ruleset`,
      inspectIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_CANDIDATE_RULESET",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "The token cannot read one or more required repository settings fields.",
      "sign in with admin or Contents read permission, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:unreadable-field`,
      inspectIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "Repository merge methods disagree with the ruleset's allowed merge methods.",
      "align merge methods in repository-settings.json, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:merge-conflict`,
      inspectIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: inspectIdentity,
    trigger:
      "The live ruleset contains unmanaged rule types that apply would remove without --allow-remove-unmanaged-rules.",
    guidance: {
      next: {
        kind: "command",
        command: applyIdentity,
        args: [...targetBindingArgs, "--allow-remove-unmanaged-rules"],
      },
    },
    repairAction:
      "Repair: preserve them in GitHub or rerun apply with --allow-remove-unmanaged-rules and the target --repo and --root flags shown in next.",
    independentObservable: `${inspectIdentity}:unmanaged-rules`,
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_UNMANAGED_RULES",
  }),
  station(cliCauses, {
    ...inspectRefusalFields(
      "Reading rule suites returned HTTP 403.",
      "ask a repository admin to inspect rule suites or grant read access.",
      `${inspectIdentity}:rule-suites-forbidden`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_RULE_SUITES_FORBIDDEN",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "repository-settings.json or .github/workflows/ci.yml is missing or invalid.",
      "restore repository-settings.json and .github/workflows/ci.yml, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:invalid-definition`,
      inspectIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
  }),
  station(cliCauses, {
    ...inspectRefusalFields(
      "No GitHub owner/name could be resolved from --repo, origin, or repository.json.",
      "pass --repo owner/name or configure a GitHub origin remote.",
      `${inspectIdentity}:repository-unknown`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
  }),
  station(cliCauses, {
    ...inspectRerunRefusalFields(
      "A GitHub API request returned an unexpected error.",
      "resolve the GitHub API error, then rerun with the target --repo and --root flags shown in next.",
      `${inspectIdentity}:api-failed`,
      inspectIdentity,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
  }),
] as const;

function applyRefusalFields(
  trigger: string,
  repair: string,
  observable: string,
) {
  const repairAction = `Repair: ${repair}`;
  return {
    ...readOnlyDefaults,
    commandIdentity: applyIdentity,
    trigger,
    guidance: { next: { kind: "instruction", text: repairAction } },
    repairAction,
    independentObservable: observable,
  } as const;
}

function applyRerunRefusalFields(
  trigger: string,
  repair: string,
  observable: string,
) {
  return {
    ...readOnlyDefaults,
    commandIdentity: applyIdentity,
    trigger,
    guidance: {
      next: {
        kind: "command",
        command: applyIdentity,
        args: [...targetBindingArgs],
      },
    },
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

export const applyStations = [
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
    ...applyRerunRefusalFields(
      "gh is not signed in or credentials were refused.",
      "run gh auth login, then rerun with the target --repo and --root flags shown in next.",
      `${applyIdentity}:not-authenticated`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
  }),
  station(cliCauses, {
    ...applyRerunRefusalFields(
      "The signed-in account lacks admin permission on the repository.",
      "sign in as an account with admin on the repository, then rerun with the target --repo and --root flags shown in next.",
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
    ...applyRerunRefusalFields(
      "More than one repository ruleset shares the configured ruleset name.",
      "remove or rename the duplicate rulesets, then rerun with the target --repo and --root flags shown in next.",
      `${applyIdentity}:duplicate-ruleset`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
  }),
  station(cliCauses, {
    ...applyRerunRefusalFields(
      "No ruleset has the configured name, but a ruleset under another name has the same target and conditions.",
      "rename the candidate ruleset to the configured name so the next run updates it, or delete it, then rerun with the target --repo and --root flags shown in next.",
      `${applyIdentity}:candidate-ruleset`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_CANDIDATE_RULESET",
  }),
  station(cliCauses, {
    ...applyRerunRefusalFields(
      "The token cannot read one or more required repository settings fields.",
      "sign in with admin or Contents read permission, then rerun with the target --repo and --root flags shown in next.",
      `${applyIdentity}:unreadable-field`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
  }),
  station(cliCauses, {
    ...applyRerunRefusalFields(
      "Repository merge methods disagree with the ruleset's allowed merge methods.",
      "align merge methods in repository-settings.json, then rerun with the target --repo and --root flags shown in next.",
      `${applyIdentity}:merge-conflict`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: applyIdentity,
    trigger:
      "The live ruleset contains unmanaged rule types that apply would remove without --allow-remove-unmanaged-rules.",
    guidance: {
      next: {
        kind: "command",
        command: applyIdentity,
        args: [...targetBindingArgs, "--allow-remove-unmanaged-rules"],
      },
    },
    repairAction:
      "Repair: preserve them in GitHub or rerun apply with --allow-remove-unmanaged-rules and the target --repo and --root flags shown in next.",
    independentObservable: `${applyIdentity}:unmanaged-rules`,
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_UNMANAGED_RULES",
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
    ...applyRerunRefusalFields(
      "repository-settings.json or .github/workflows/ci.yml is missing or invalid.",
      "restore repository-settings.json and .github/workflows/ci.yml, then rerun with the target --repo and --root flags shown in next.",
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
    ...applyRerunRefusalFields(
      "A GitHub API request returned an unexpected error before writing.",
      "resolve the GitHub API error, then rerun with the target --repo and --root flags shown in next.",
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
      "Check permissions and integrity of the state folder (TEMPLATE_STATE_HOME, or XDG_STATE_HOME) and run bun run pending before reapplying.",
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
      "Run bun run pending to see which settings writes confirmed, compare live GitHub settings with bun run repo-settings --plan, and wait for a qualified close before reapplying the remaining changes.",
      `${applyIdentity}:partial`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_PARTIAL",
  }),
  station(cliCauses, {
    ...handoffFields(
      "Repository settings apply started writing and could not confirm the final state.",
      "Repository settings apply ended with unconfirmed remote state.",
      "Run bun run pending to see the unconfirmed operation id, inspect the live repository settings on GitHub with bun run repo-settings --plan, and wait for a qualified close before reapplying.",
      `${applyIdentity}:unknown`,
    ),
    causeCode: "DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_UNKNOWN",
  }),
] as const;
