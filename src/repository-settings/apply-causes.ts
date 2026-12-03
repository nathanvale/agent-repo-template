import type { commonCauses } from "agent-cli-kernel";
import { station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { readOnlyDefaults } from "../command-words.ts";
import { pendingStep } from "../state-home.ts";

export const completed =
  "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;
export const applyIdentity = "bun-typescript-template.repo-settings.apply";
const inspectIdentity = "bun-typescript-template.repo-settings";

export const unresolvedRepair =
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
] as const;
