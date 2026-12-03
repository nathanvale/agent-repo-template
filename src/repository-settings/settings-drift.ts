import {
  compareText,
  ownField,
  readText,
  unknownList,
  type ActionsFields,
  type RepositoryFields,
  type RulesetRecord,
  type AdvisoryFields,
  type FeatureState,
  type SettingsDefinition,
  targetRulesetRecord,
} from "./settings-definition.ts";

export type SettingsDrift = {
  readonly area: "repository" | "security" | "actions" | "ruleset";
  readonly field: string;
  readonly current: unknown;
  readonly wanted: unknown;
};

export type LiveRepositoryState = {
  readonly defaultBranch: string;
  readonly isPrivate: boolean;
  readonly admin: boolean;
  readonly repository: RepositoryFields;
  readonly security: AdvisoryFields;
  readonly actions: ActionsFields;
  readonly matchedRulesetId: number | undefined;
  readonly liveRuleset: Record<string, unknown> | undefined;
  readonly candidateRulesets: readonly {
    readonly id: number;
    readonly name: string;
  }[];
  readonly recentChecks: readonly string[];
};

export type SettingsPlan = {
  readonly differences: readonly SettingsDrift[];
  readonly warnings: readonly string[];
  readonly rulesetAction: "none" | "create" | "update";
  readonly matchedRulesetId: number | undefined;
  readonly wantedRuleset: RulesetRecord;
  readonly manualChecklist: readonly string[];
  readonly admin: boolean;
};

const repositoryBooleanKeys = [
  "allow_merge_commit",
  "allow_squash_merge",
  "allow_rebase_merge",
  "allow_auto_merge",
  "delete_branch_on_merge",
  "allow_update_branch",
  "has_wiki",
  "has_projects",
] as const;

const repositoryStringKeys = [
  "squash_merge_commit_title",
  "squash_merge_commit_message",
] as const;

function readVisibleBoolean(
  repo: unknown,
  field: string,
):
  | { readonly ok: true; readonly value: boolean }
  | { readonly ok: false; readonly field: string } {
  const value = ownField(repo, field);
  if (typeof value !== "boolean") return { ok: false, field };
  return { ok: true, value };
}

function readVisibleString(
  repo: unknown,
  field: string,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly field: string } {
  const value = ownField(repo, field);
  if (typeof value !== "string" || value.trim() === "")
    return { ok: false, field };
  return { ok: true, value };
}

function readVisibleFeatureState(
  repo: unknown,
  field: "secret_scanning" | "secret_scanning_push_protection",
):
  | { readonly ok: true; readonly value: FeatureState }
  | { readonly ok: false; readonly field: string } {
  const analysis = ownField(repo, "security_and_analysis");
  const entry = ownField(analysis, field);
  const status = ownField(entry, "status");
  if (status !== "enabled" && status !== "disabled")
    return { ok: false, field: `security_and_analysis.${field}.status` };
  return { ok: true, value: status };
}

function buildRepositoryFields(
  booleans: ReadonlyMap<string, boolean>,
  strings: ReadonlyMap<string, string>,
  features: ReadonlyMap<string, FeatureState>,
): RepositoryFields {
  const flag = (key: string) => booleans.get(key) === true;
  const text = (key: string) => strings.get(key) ?? "";
  const feature = (key: string): FeatureState =>
    features.get(key) === "enabled" ? "enabled" : "disabled";
  return {
    allow_merge_commit: flag("allow_merge_commit"),
    allow_squash_merge: flag("allow_squash_merge"),
    allow_rebase_merge: flag("allow_rebase_merge"),
    allow_auto_merge: flag("allow_auto_merge"),
    delete_branch_on_merge: flag("delete_branch_on_merge"),
    allow_update_branch: flag("allow_update_branch"),
    squash_merge_commit_title: text("squash_merge_commit_title"),
    squash_merge_commit_message: text("squash_merge_commit_message"),
    has_wiki: flag("has_wiki"),
    has_projects: flag("has_projects"),
    secret_scanning: feature("secret_scanning"),
    secret_scanning_push_protection: feature("secret_scanning_push_protection"),
  };
}

const securityFeatureKeys = [
  "secret_scanning",
  "secret_scanning_push_protection",
] as const;

export function readRepositoryFields(
  repo: unknown,
):
  | { readonly ok: true; readonly fields: RepositoryFields }
  | { readonly ok: false; readonly unreadableFields: readonly string[] } {
  const unreadable: string[] = [];
  const booleans = new Map<string, boolean>();
  for (const key of repositoryBooleanKeys) {
    const read = readVisibleBoolean(repo, key);
    if (!read.ok) unreadable.push(read.field);
    else booleans.set(key, read.value);
  }
  const strings = new Map<string, string>();
  for (const key of repositoryStringKeys) {
    const read = readVisibleString(repo, key);
    if (!read.ok) unreadable.push(read.field);
    else strings.set(key, read.value);
  }
  const features = new Map<string, FeatureState>();
  for (const key of securityFeatureKeys) {
    const read = readVisibleFeatureState(repo, key);
    if (!read.ok) unreadable.push(read.field);
    else features.set(key, read.value);
  }
  if (unreadable.length > 0) return { ok: false, unreadableFields: unreadable };
  return {
    ok: true,
    fields: buildRepositoryFields(booleans, strings, features),
  };
}

const pullRequestBooleanKeys = [
  "dismiss_stale_reviews_on_push",
  "require_code_owner_review",
  "require_last_push_approval",
  "required_review_thread_resolution",
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validatePullRequestRule(
  parameters: unknown,
  unreadable: string[],
): void {
  if (!isPlainRecord(parameters)) {
    unreadable.push("ruleset.rules.pull_request.parameters");
    return;
  }
  for (const key of pullRequestBooleanKeys) {
    if (typeof ownField(parameters, key) !== "boolean")
      unreadable.push(`ruleset.rules.pull_request.parameters.${key}`);
  }
  const reviewCount = ownField(parameters, "required_approving_review_count");
  if (
    typeof reviewCount !== "number" ||
    !Number.isSafeInteger(reviewCount) ||
    reviewCount < 0
  ) {
    unreadable.push(
      "ruleset.rules.pull_request.parameters.required_approving_review_count",
    );
  }
  const methods = ownField(parameters, "allowed_merge_methods");
  if (
    methods !== undefined &&
    (!Array.isArray(methods) ||
      methods.some((item) => typeof item !== "string"))
  ) {
    unreadable.push(
      "ruleset.rules.pull_request.parameters.allowed_merge_methods",
    );
  }
  const reviewers = ownField(parameters, "required_reviewers");
  if (reviewers !== undefined && !Array.isArray(reviewers)) {
    unreadable.push("ruleset.rules.pull_request.parameters.required_reviewers");
  }
}

function validateRequiredChecksRule(
  parameters: unknown,
  unreadable: string[],
): void {
  if (!isPlainRecord(parameters)) {
    unreadable.push("ruleset.rules.required_status_checks.parameters");
    return;
  }
  if (
    typeof ownField(parameters, "strict_required_status_checks_policy") !==
    "boolean"
  ) {
    unreadable.push(
      "ruleset.rules.required_status_checks.parameters.strict_required_status_checks_policy",
    );
  }
  const enforceOnCreate = ownField(parameters, "do_not_enforce_on_create");
  if (enforceOnCreate !== undefined && typeof enforceOnCreate !== "boolean") {
    unreadable.push(
      "ruleset.rules.required_status_checks.parameters.do_not_enforce_on_create",
    );
  }
  if (!Array.isArray(ownField(parameters, "required_status_checks"))) {
    unreadable.push(
      "ruleset.rules.required_status_checks.parameters.required_status_checks",
    );
  }
}

function validateCopilotRule(parameters: unknown, unreadable: string[]): void {
  if (!isPlainRecord(parameters)) {
    unreadable.push("ruleset.rules.copilot_code_review.parameters");
    return;
  }
  if (typeof ownField(parameters, "review_draft_pull_requests") !== "boolean") {
    unreadable.push(
      "ruleset.rules.copilot_code_review.parameters.review_draft_pull_requests",
    );
  }
  if (typeof ownField(parameters, "review_on_push") !== "boolean") {
    unreadable.push(
      "ruleset.rules.copilot_code_review.parameters.review_on_push",
    );
  }
}

export function checkLiveRuleset(raw: unknown): readonly string[] {
  const unreadable: string[] = [];
  if (!isPlainRecord(raw)) return ["ruleset"];
  if (!Array.isArray(ownField(raw, "bypass_actors")))
    unreadable.push("ruleset.bypass_actors");
  const rules = ownField(raw, "rules");
  if (!Array.isArray(rules)) {
    unreadable.push("ruleset.rules");
    return unreadable;
  }
  for (const rule of rules) {
    if (!isPlainRecord(rule)) {
      unreadable.push("ruleset.rules");
      continue;
    }
    const type = ownField(rule, "type");
    const parameters = ownField(rule, "parameters");
    if (type === "pull_request")
      validatePullRequestRule(parameters, unreadable);
    else if (type === "required_status_checks")
      validateRequiredChecksRule(parameters, unreadable);
    else if (type === "copilot_code_review")
      validateCopilotRule(parameters, unreadable);
  }
  return unreadable;
}

function normalisePullRequestParameters(
  parameters: unknown,
): Record<string, unknown> {
  const methodsRaw = ownField(parameters, "allowed_merge_methods");
  const allowedMethods = Array.isArray(methodsRaw)
    ? methodsRaw
        .filter((item): item is string => typeof item === "string")
        .sort(compareText)
    : [];
  const reviewersRaw = ownField(parameters, "required_reviewers");
  return {
    allowed_merge_methods: allowedMethods,
    dismiss_stale_reviews_on_push: Boolean(
      ownField(parameters, "dismiss_stale_reviews_on_push"),
    ),
    require_code_owner_review: Boolean(
      ownField(parameters, "require_code_owner_review"),
    ),
    require_last_push_approval: Boolean(
      ownField(parameters, "require_last_push_approval"),
    ),
    required_approving_review_count: Number(
      ownField(parameters, "required_approving_review_count") ?? 0,
    ),
    required_review_thread_resolution: Boolean(
      ownField(parameters, "required_review_thread_resolution"),
    ),
    required_reviewers: unknownList(reviewersRaw),
  };
}

function normaliseRequiredStatusChecks(
  parameters: unknown,
): Record<string, unknown> {
  const rawChecks = unknownList(ownField(parameters, "required_status_checks"));
  const checks = rawChecks
    .map((entry) => ({
      context: readText(ownField(entry, "context")),
      integration_id:
        ownField(entry, "integration_id") === undefined
          ? null
          : Number(ownField(entry, "integration_id")),
    }))
    .sort((left, right) => compareText(left.context, right.context));
  return {
    do_not_enforce_on_create: Boolean(
      ownField(parameters, "do_not_enforce_on_create"),
    ),
    strict_required_status_checks_policy: Boolean(
      ownField(parameters, "strict_required_status_checks_policy"),
    ),
    required_status_checks: checks,
  };
}

function normaliseCopilotParameters(
  parameters: unknown,
): Record<string, unknown> {
  return {
    review_draft_pull_requests: Boolean(
      ownField(parameters, "review_draft_pull_requests"),
    ),
    review_on_push: Boolean(ownField(parameters, "review_on_push")),
  };
}

function normaliseRule(rule: unknown): Record<string, unknown> {
  const type = readText(ownField(rule, "type"));
  const parameters = ownField(rule, "parameters");
  if (type === "pull_request")
    return { type, parameters: normalisePullRequestParameters(parameters) };
  if (type === "required_status_checks")
    return { type, parameters: normaliseRequiredStatusChecks(parameters) };
  if (type === "copilot_code_review")
    return { type, parameters: normaliseCopilotParameters(parameters) };
  if (parameters === undefined) return { type };
  return { type, parameters };
}

export function rulesetRecord(raw: unknown): Record<string, unknown> {
  const conditions = ownField(raw, "conditions");
  const refName = ownField(conditions, "ref_name");
  const includeRaw = ownField(refName, "include");
  const excludeRaw = ownField(refName, "exclude");
  const bypassRaw = ownField(raw, "bypass_actors");
  const rulesRaw = unknownList(ownField(raw, "rules"));

  const include = Array.isArray(includeRaw)
    ? includeRaw
        .filter((item): item is string => typeof item === "string")
        .sort(compareText)
    : [];
  const exclude = Array.isArray(excludeRaw)
    ? excludeRaw
        .filter((item): item is string => typeof item === "string")
        .sort(compareText)
    : [];
  const rules = rulesRaw
    .map(normaliseRule)
    .sort((left, right) =>
      compareText(readText(left["type"]), readText(right["type"])),
    );

  return {
    name: readText(ownField(raw, "name")),
    target: readText(ownField(raw, "target")),
    enforcement: readText(ownField(raw, "enforcement")),
    bypass_actors: unknownList(bypassRaw),
    conditions: {
      ref_name: { include, exclude },
    },
    rules,
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value).sort(compareText);
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${stableJson(ownField(value, key))}`,
    );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

function pushDiff(
  differences: SettingsDrift[],
  area: SettingsDrift["area"],
  field: string,
  current: unknown,
  wanted: unknown,
): void {
  if (stableJson(current) !== stableJson(wanted))
    differences.push({ area, field, current, wanted });
}

function compareExistingRuleset(
  liveRuleset: Record<string, unknown>,
  normalisedWanted: Record<string, unknown>,
  differences: SettingsDrift[],
): SettingsPlan["rulesetAction"] {
  const normalisedLive = rulesetRecord(liveRuleset);
  const before = differences.length;
  for (const key of [
    "name",
    "target",
    "enforcement",
    "bypass_actors",
    "conditions",
  ] as const) {
    pushDiff(
      differences,
      "ruleset",
      `ruleset.${key}`,
      normalisedLive[key],
      normalisedWanted[key],
    );
  }
  const liveByType = new Map<string, unknown>(
    unknownList(normalisedLive["rules"]).map((rule) => [
      readText(ownField(rule, "type")),
      rule,
    ]),
  );
  const wantedByType = new Map<string, unknown>(
    unknownList(normalisedWanted["rules"]).map((rule) => [
      readText(ownField(rule, "type")),
      rule,
    ]),
  );
  const allTypes = [
    ...new Set([...liveByType.keys(), ...wantedByType.keys()]),
  ].sort(compareText);
  for (const type of allTypes) {
    pushDiff(
      differences,
      "ruleset",
      `ruleset.rules.${type}`,
      liveByType.get(type) ?? null,
      wantedByType.get(type) ?? null,
    );
  }
  return differences.length > before ? "update" : "none";
}

function compareSection(
  area: "repository" | "security" | "actions",
  liveSection: unknown,
  wantedSection: Record<string, unknown>,
  differences: SettingsDrift[],
): void {
  for (const [key, wanted] of Object.entries(wantedSection)) {
    pushDiff(
      differences,
      area,
      `${area}.${key}`,
      ownField(liveSection, key),
      wanted,
    );
  }
}

export function compareSettings(
  live: LiveRepositoryState,
  definition: SettingsDefinition,
  checkContexts: readonly string[],
): SettingsPlan {
  const differences: SettingsDrift[] = [];
  const warnings: string[] = [];

  compareSection(
    "repository",
    live.repository,
    definition.repository,
    differences,
  );
  compareSection("security", live.security, definition.security, differences);
  compareSection("actions", live.actions, definition.actions, differences);

  const wantedRuleset = targetRulesetRecord(definition, checkContexts);
  const normalisedWanted = rulesetRecord(wantedRuleset);
  let rulesetAction: SettingsPlan["rulesetAction"];

  if (live.liveRuleset === undefined) {
    rulesetAction = "create";
    differences.push({
      area: "ruleset",
      field: `ruleset.${definition.ruleset.name}`,
      current: null,
      wanted: normalisedWanted,
    });
    for (const candidate of live.candidateRulesets) {
      warnings.push(
        `No ruleset named ${JSON.stringify(definition.ruleset.name)}; found ${JSON.stringify(candidate.name)} (id ${String(candidate.id)}) with the same target and conditions. Will not auto-adopt it.`,
      );
    }
  } else {
    rulesetAction = compareExistingRuleset(
      live.liveRuleset,
      normalisedWanted,
      differences,
    );
  }

  const knownChecks = new Set(live.recentChecks);
  for (const context of checkContexts) {
    if (!knownChecks.has(context)) {
      warnings.push(
        `Required status check ${JSON.stringify(context)} has not been seen in recent check runs on ${live.defaultBranch} or recent pull requests; GitHub cannot require a check until it runs.`,
      );
    }
  }

  return {
    differences,
    warnings,
    rulesetAction,
    matchedRulesetId: live.matchedRulesetId,
    wantedRuleset,
    manualChecklist: definition.manual_checklist,
    admin: live.admin,
  };
}

export function formatDriftLine(diff: SettingsDrift): string {
  return `${diff.field}: ${JSON.stringify(diff.current)} -> ${JSON.stringify(diff.wanted)}`;
}
