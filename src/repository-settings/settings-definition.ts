import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SETTINGS_DEFINITION_FILE = "repository-settings.json";
export const HOSTED_CHECK_WORKFLOW_FILE = ".github/workflows/ci.yml";

export type FeatureState = "enabled" | "disabled";

export type RepositoryFields = {
  readonly allow_merge_commit: boolean;
  readonly allow_squash_merge: boolean;
  readonly allow_rebase_merge: boolean;
  readonly allow_auto_merge: boolean;
  readonly delete_branch_on_merge: boolean;
  readonly allow_update_branch: boolean;
  readonly merge_commit_title: string;
  readonly merge_commit_message: string;
  readonly has_wiki: boolean;
  readonly has_projects: boolean;
  readonly secret_scanning: FeatureState;
  readonly secret_scanning_push_protection: FeatureState;
};

export type AdvisoryFields = {
  readonly automated_security_fixes: boolean;
  readonly private_vulnerability_reporting: boolean;
};

export type ActionsFields = {
  readonly default_workflow_permissions: string;
  readonly can_approve_pull_request_reviews: boolean;
  readonly fork_pr_contributor_approval: string;
  readonly artifact_and_log_retention_days: number;
};

export type PullRequestParameters = {
  readonly allowed_merge_methods: readonly string[];
  readonly dismiss_stale_reviews_on_push: boolean;
  readonly require_code_owner_review: boolean;
  readonly require_last_push_approval: boolean;
  readonly required_approving_review_count: number;
  readonly required_review_thread_resolution: boolean;
  readonly required_reviewers: readonly unknown[];
};

export type ReviewParameters = {
  readonly review_draft_pull_requests: boolean;
  readonly review_on_push: boolean;
};

export type RulesetDefinition = {
  readonly name: string;
  readonly target: string;
  readonly enforcement: string;
  readonly bypass_actors: readonly unknown[];
  readonly conditions: {
    readonly ref_name: {
      readonly include: readonly string[];
      readonly exclude: readonly string[];
    };
  };
  readonly required_status_checks_integration_id: number;
  readonly strict_required_status_checks_policy: boolean;
  readonly do_not_enforce_on_create: boolean;
  readonly pull_request: PullRequestParameters;
  readonly copilot_code_review: ReviewParameters;
};

export type SettingsDefinition = {
  readonly repository: RepositoryFields;
  readonly security: AdvisoryFields;
  readonly actions: ActionsFields;
  readonly ruleset: RulesetDefinition;
  readonly manual_checklist: readonly string[];
};

export type RequiredCheck = {
  readonly context: string;
  readonly integration_id: number;
};

export type RulesetRule =
  | { readonly type: "deletion" }
  | { readonly type: "non_fast_forward" }
  | {
      readonly type: "pull_request";
      readonly parameters: PullRequestParameters;
    }
  | {
      readonly type: "required_status_checks";
      readonly parameters: {
        readonly do_not_enforce_on_create: boolean;
        readonly strict_required_status_checks_policy: boolean;
        readonly required_status_checks: readonly RequiredCheck[];
      };
    }
  | {
      readonly type: "copilot_code_review";
      readonly parameters: ReviewParameters;
    };

export type RulesetRecord = {
  readonly name: string;
  readonly target: string;
  readonly enforcement: string;
  readonly bypass_actors: readonly unknown[];
  readonly conditions: {
    readonly ref_name: {
      readonly include: readonly string[];
      readonly exclude: readonly string[];
    };
  };
  readonly rules: readonly RulesetRule[];
};

export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function ownField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

export function readText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function unknownList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? Array.from<unknown>(value) : [];
}

function recordObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(
      `${label} must be a JSON object. Repair: restore ${SETTINGS_DEFINITION_FILE} from the template.`,
    );
  return Object.fromEntries(Object.entries(value));
}

function requireBoolean(
  object: Record<string, unknown>,
  key: string,
  section: string,
): boolean {
  const value = object[key];
  if (typeof value !== "boolean")
    throw new Error(
      `${SETTINGS_DEFINITION_FILE}: ${section}.${key} must be a boolean. Repair: set ${section}.${key} to true or false in ${SETTINGS_DEFINITION_FILE}.`,
    );
  return value;
}

function requireString(
  object: Record<string, unknown>,
  key: string,
  section: string,
): string {
  const value = object[key];
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(
      `${SETTINGS_DEFINITION_FILE}: ${section}.${key} must be a non-empty string. Repair: set ${section}.${key} in ${SETTINGS_DEFINITION_FILE}.`,
    );
  return value;
}

function requireInteger(
  object: Record<string, unknown>,
  key: string,
  section: string,
): number {
  const value = object[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error(
      `${SETTINGS_DEFINITION_FILE}: ${section}.${key} must be a non-negative integer. Repair: set ${section}.${key} in ${SETTINGS_DEFINITION_FILE}.`,
    );
  return value;
}

function requireSecurityStatus(
  object: Record<string, unknown>,
  key: string,
  section: string,
): FeatureState {
  const value = object[key];
  if (value !== "enabled" && value !== "disabled")
    throw new Error(
      `${SETTINGS_DEFINITION_FILE}: ${section}.${key} must be "enabled" or "disabled". Repair: update ${section}.${key} in ${SETTINGS_DEFINITION_FILE}.`,
    );
  return value;
}

function requireStringList(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new Error(
      `${SETTINGS_DEFINITION_FILE}: ${label} must be an array of strings. Repair: fix ${label} in ${SETTINGS_DEFINITION_FILE}.`,
    );
  return value.filter((item): item is string => typeof item === "string");
}

function requireArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value))
    throw new Error(
      `${SETTINGS_DEFINITION_FILE}: ${label} must be an array. Repair: fix ${label} in ${SETTINGS_DEFINITION_FILE}.`,
    );
  return Array.from<unknown>(value);
}

function parseSettingsDefinition(raw: unknown): SettingsDefinition {
  const root = recordObject(raw, SETTINGS_DEFINITION_FILE);
  const repo = recordObject(root["repository"], "repository");
  const security = recordObject(root["security"], "security");
  const actions = recordObject(root["actions"], "actions");
  const ruleset = recordObject(root["ruleset"], "ruleset");
  const conditions = recordObject(ruleset["conditions"], "ruleset.conditions");
  const refName = recordObject(
    conditions["ref_name"],
    "ruleset.conditions.ref_name",
  );
  const pullRequest = recordObject(
    ruleset["pull_request"],
    "ruleset.pull_request",
  );
  const copilot = recordObject(
    ruleset["copilot_code_review"],
    "ruleset.copilot_code_review",
  );

  return {
    repository: {
      allow_merge_commit: requireBoolean(
        repo,
        "allow_merge_commit",
        "repository",
      ),
      allow_squash_merge: requireBoolean(
        repo,
        "allow_squash_merge",
        "repository",
      ),
      allow_rebase_merge: requireBoolean(
        repo,
        "allow_rebase_merge",
        "repository",
      ),
      allow_auto_merge: requireBoolean(repo, "allow_auto_merge", "repository"),
      delete_branch_on_merge: requireBoolean(
        repo,
        "delete_branch_on_merge",
        "repository",
      ),
      allow_update_branch: requireBoolean(
        repo,
        "allow_update_branch",
        "repository",
      ),
      merge_commit_title: requireString(
        repo,
        "merge_commit_title",
        "repository",
      ),
      merge_commit_message: requireString(
        repo,
        "merge_commit_message",
        "repository",
      ),
      has_wiki: requireBoolean(repo, "has_wiki", "repository"),
      has_projects: requireBoolean(repo, "has_projects", "repository"),
      secret_scanning: requireSecurityStatus(
        repo,
        "secret_scanning",
        "repository",
      ),
      secret_scanning_push_protection: requireSecurityStatus(
        repo,
        "secret_scanning_push_protection",
        "repository",
      ),
    },
    security: {
      automated_security_fixes: requireBoolean(
        security,
        "automated_security_fixes",
        "security",
      ),
      private_vulnerability_reporting: requireBoolean(
        security,
        "private_vulnerability_reporting",
        "security",
      ),
    },
    actions: {
      default_workflow_permissions: requireString(
        actions,
        "default_workflow_permissions",
        "actions",
      ),
      can_approve_pull_request_reviews: requireBoolean(
        actions,
        "can_approve_pull_request_reviews",
        "actions",
      ),
      fork_pr_contributor_approval: requireString(
        actions,
        "fork_pr_contributor_approval",
        "actions",
      ),
      artifact_and_log_retention_days: requireInteger(
        actions,
        "artifact_and_log_retention_days",
        "actions",
      ),
    },
    ruleset: {
      name: requireString(ruleset, "name", "ruleset"),
      target: requireString(ruleset, "target", "ruleset"),
      enforcement: requireString(ruleset, "enforcement", "ruleset"),
      bypass_actors: requireArray(
        ruleset["bypass_actors"],
        "ruleset.bypass_actors",
      ),
      conditions: {
        ref_name: {
          include: requireStringList(
            refName["include"],
            "ruleset.conditions.ref_name.include",
          ),
          exclude: requireStringList(
            refName["exclude"],
            "ruleset.conditions.ref_name.exclude",
          ),
        },
      },
      required_status_checks_integration_id: requireInteger(
        ruleset,
        "required_status_checks_integration_id",
        "ruleset",
      ),
      strict_required_status_checks_policy: requireBoolean(
        ruleset,
        "strict_required_status_checks_policy",
        "ruleset",
      ),
      do_not_enforce_on_create: requireBoolean(
        ruleset,
        "do_not_enforce_on_create",
        "ruleset",
      ),
      pull_request: {
        allowed_merge_methods: requireStringList(
          pullRequest["allowed_merge_methods"],
          "ruleset.pull_request.allowed_merge_methods",
        ),
        dismiss_stale_reviews_on_push: requireBoolean(
          pullRequest,
          "dismiss_stale_reviews_on_push",
          "ruleset.pull_request",
        ),
        require_code_owner_review: requireBoolean(
          pullRequest,
          "require_code_owner_review",
          "ruleset.pull_request",
        ),
        require_last_push_approval: requireBoolean(
          pullRequest,
          "require_last_push_approval",
          "ruleset.pull_request",
        ),
        required_approving_review_count: requireInteger(
          pullRequest,
          "required_approving_review_count",
          "ruleset.pull_request",
        ),
        required_review_thread_resolution: requireBoolean(
          pullRequest,
          "required_review_thread_resolution",
          "ruleset.pull_request",
        ),
        required_reviewers: requireArray(
          pullRequest["required_reviewers"],
          "ruleset.pull_request.required_reviewers",
        ),
      },
      copilot_code_review: {
        review_draft_pull_requests: requireBoolean(
          copilot,
          "review_draft_pull_requests",
          "ruleset.copilot_code_review",
        ),
        review_on_push: requireBoolean(
          copilot,
          "review_on_push",
          "ruleset.copilot_code_review",
        ),
      },
    },
    manual_checklist: requireStringList(
      root["manual_checklist"],
      "manual_checklist",
    ),
  };
}

export function readSettingsDefinition(root: string): SettingsDefinition {
  const file = join(root, SETTINGS_DEFINITION_FILE);
  if (!existsSync(file))
    throw new Error(
      `${SETTINGS_DEFINITION_FILE} is missing from ${root}. Repair: restore ${SETTINGS_DEFINITION_FILE} from the template.`,
    );
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  return parseSettingsDefinition(parsed);
}

function matrixEntryObjects(
  value: unknown,
): readonly Record<string, unknown>[] {
  const entries: Record<string, unknown>[] = [];
  for (const item of unknownList(value)) {
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      entries.push(Object.fromEntries(Object.entries(item)));
    }
  }
  return entries;
}

function matrixValueText(value: unknown): string {
  if (typeof value === "object" && value !== null) {
    return JSON.stringify(value);
  }
  return String(value);
}

function matrixBaseCombinations(
  axes: readonly (readonly [string, readonly unknown[]])[],
): Record<string, unknown>[] {
  let combos: Record<string, unknown>[] = [{}];
  for (const [axis, values] of axes) {
    const next: Record<string, unknown>[] = [];
    for (const prefix of combos) {
      for (const value of values) next.push({ ...prefix, [axis]: value });
    }
    combos = next;
  }
  return combos;
}

function matrixAxes(
  matrix: Record<string, unknown>,
): readonly (readonly [string, readonly unknown[]])[] {
  const axes: [string, readonly unknown[]][] = [];
  for (const [axis, values] of Object.entries(matrix)) {
    if (axis === "include" || axis === "exclude" || !Array.isArray(values))
      continue;
    if (values.length > 0) axes.push([axis, Array.from<unknown>(values)]);
  }
  return axes;
}

function matchesAllEntries(
  combo: Record<string, unknown>,
  matcher: Record<string, unknown>,
): boolean {
  const entries = Object.entries(matcher);
  if (entries.length === 0) return false;
  return entries.every(
    ([key, value]) =>
      Object.hasOwn(combo, key) &&
      matrixValueText(combo[key]) === matrixValueText(value),
  );
}

function matchesOverlappingEntries(
  combo: Record<string, unknown>,
  addition: Record<string, unknown>,
): boolean {
  const overlapping = Object.entries(addition).filter(([key]) =>
    Object.hasOwn(combo, key),
  );
  if (overlapping.length === 0) return false;
  return overlapping.every(
    ([key, value]) => matrixValueText(combo[key]) === matrixValueText(value),
  );
}

function mergeMissingKeys(
  combo: Record<string, unknown>,
  addition: Record<string, unknown>,
): void {
  for (const [key, value] of Object.entries(addition)) {
    if (!Object.hasOwn(combo, key)) combo[key] = value;
  }
}

function applySingleInclude(
  combos: Record<string, unknown>[],
  addition: Record<string, unknown>,
): void {
  const matching = combos.filter((combo) =>
    matchesOverlappingEntries(combo, addition),
  );
  if (matching.length === 0) {
    combos.push({ ...addition });
    return;
  }
  for (const combo of matching) mergeMissingKeys(combo, addition);
}

function applyMatrixIncludes(
  combos: Record<string, unknown>[],
  includes: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const result = combos.map((combo) => ({ ...combo }));
  for (const addition of includes) applySingleInclude(result, addition);
  return result;
}

function formatMatrixJobName(
  baseName: string,
  combo: Record<string, unknown>,
  axisNames: readonly string[],
): string {
  if (baseName.includes("${{")) {
    return baseName.replace(
      /\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}/g,
      (_match, key: string) =>
        Object.hasOwn(combo, key) ? matrixValueText(combo[key]) : "",
    );
  }
  const baseValues = axisNames
    .filter((axis) => Object.hasOwn(combo, axis))
    .map((axis) => matrixValueText(combo[axis]));
  const values =
    baseValues.length > 0
      ? baseValues
      : Object.values(combo).map((value) => matrixValueText(value));
  return values.length === 0 ? baseName : `${baseName} (${values.join(", ")})`;
}

function expandJobContexts(jobId: string, job: unknown): readonly string[] {
  const customName = ownField(job, "name");
  const baseName =
    typeof customName === "string" && customName.trim() !== ""
      ? customName.trim()
      : jobId;
  const matrix = ownField(ownField(job, "strategy"), "matrix");
  if (typeof matrix !== "object" || matrix === null || Array.isArray(matrix))
    return [baseName];
  const matrixRecord = Object.fromEntries(Object.entries(matrix));
  const axes = matrixAxes(matrixRecord);
  const excludes = matrixEntryObjects(matrixRecord["exclude"]);
  const includes = matrixEntryObjects(matrixRecord["include"]);
  if (axes.length === 0 && includes.length === 0) return [baseName];
  const baseCombos = axes.length > 0 ? matrixBaseCombinations(axes) : [];
  const filtered = baseCombos.filter(
    (combo) => !excludes.some((rule) => matchesAllEntries(combo, rule)),
  );
  const finalCombos = applyMatrixIncludes(filtered, includes);
  const axisNames = axes.map(([axis]) => axis);
  return finalCombos.map((combo) =>
    formatMatrixJobName(baseName, combo, axisNames),
  );
}

export function workflowChecks(workflowText: string): readonly string[] {
  const parsed: unknown = Bun.YAML.parse(workflowText);
  const jobs = ownField(parsed, "jobs");
  if (typeof jobs !== "object" || jobs === null || Array.isArray(jobs))
    throw new Error(
      `${HOSTED_CHECK_WORKFLOW_FILE} has no jobs map. Repair: define jobs in ${HOSTED_CHECK_WORKFLOW_FILE} before running repo-settings.`,
    );
  const contexts: string[] = [];
  for (const [jobId, job] of Object.entries(jobs)) {
    contexts.push(...expandJobContexts(jobId, job));
  }
  return [...new Set(contexts)].sort(compareText);
}

export function readWorkflowChecks(root: string): readonly string[] {
  const file = join(root, HOSTED_CHECK_WORKFLOW_FILE);
  if (!existsSync(file))
    throw new Error(
      `${HOSTED_CHECK_WORKFLOW_FILE} is missing from ${root}. Repair: restore ${HOSTED_CHECK_WORKFLOW_FILE} before running repo-settings.`,
    );
  return workflowChecks(readFileSync(file, "utf8"));
}

export function mergeConflictError(
  definition: SettingsDefinition,
): string | undefined {
  const repoMethods: string[] = [];
  if (definition.repository.allow_merge_commit) repoMethods.push("merge");
  if (definition.repository.allow_squash_merge) repoMethods.push("squash");
  if (definition.repository.allow_rebase_merge) repoMethods.push("rebase");
  const rulesetMethods = [
    ...definition.ruleset.pull_request.allowed_merge_methods,
  ].sort(compareText);
  const sortedRepo = [...repoMethods].sort(compareText);
  if (
    sortedRepo.length === rulesetMethods.length &&
    sortedRepo.every((method, index) => method === rulesetMethods[index])
  )
    return undefined;
  return `Repository merge methods (${sortedRepo.join(", ") || "none"}) disagree with ruleset pull_request.allowed_merge_methods (${rulesetMethods.join(", ") || "none"}). Repair: align allow_merge_commit, allow_squash_merge, allow_rebase_merge and ruleset.pull_request.allowed_merge_methods in ${SETTINGS_DEFINITION_FILE}.`;
}

export function targetRulesetRecord(
  definition: SettingsDefinition,
  checkContexts: readonly string[],
): RulesetRecord {
  const checks = [...checkContexts].sort(compareText).map((context) => ({
    context,
    integration_id: definition.ruleset.required_status_checks_integration_id,
  }));
  const rules: RulesetRule[] = [
    {
      type: "copilot_code_review",
      parameters: {
        review_draft_pull_requests:
          definition.ruleset.copilot_code_review.review_draft_pull_requests,
        review_on_push: definition.ruleset.copilot_code_review.review_on_push,
      },
    },
    { type: "deletion" },
    { type: "non_fast_forward" },
    {
      type: "pull_request",
      parameters: {
        allowed_merge_methods: [
          ...definition.ruleset.pull_request.allowed_merge_methods,
        ].sort(compareText),
        dismiss_stale_reviews_on_push:
          definition.ruleset.pull_request.dismiss_stale_reviews_on_push,
        require_code_owner_review:
          definition.ruleset.pull_request.require_code_owner_review,
        require_last_push_approval:
          definition.ruleset.pull_request.require_last_push_approval,
        required_approving_review_count:
          definition.ruleset.pull_request.required_approving_review_count,
        required_review_thread_resolution:
          definition.ruleset.pull_request.required_review_thread_resolution,
        required_reviewers: [
          ...definition.ruleset.pull_request.required_reviewers,
        ],
      },
    },
    {
      type: "required_status_checks",
      parameters: {
        do_not_enforce_on_create: definition.ruleset.do_not_enforce_on_create,
        strict_required_status_checks_policy:
          definition.ruleset.strict_required_status_checks_policy,
        required_status_checks: checks,
      },
    },
  ];
  return {
    name: definition.ruleset.name,
    target: definition.ruleset.target,
    enforcement: definition.ruleset.enforcement,
    bypass_actors: [...definition.ruleset.bypass_actors],
    conditions: {
      ref_name: {
        include: [...definition.ruleset.conditions.ref_name.include],
        exclude: [...definition.ruleset.conditions.ref_name.exclude],
      },
    },
    rules,
  };
}
