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

export type WorkflowPermission = "read" | "write";

export type ActionsFields = {
  readonly default_workflow_permissions: WorkflowPermission;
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function ownField(value: unknown, key: string): unknown {
  return isPlainRecord(value)
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;
}

export function readText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function unknownList(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? Array.from<unknown>(value) : [];
}

function definitionError(detail: string, repair: string): Error {
  return new Error(
    `${SETTINGS_DEFINITION_FILE}: ${detail}. Repair: ${repair} in ${SETTINGS_DEFINITION_FILE}.`,
  );
}

function recordObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(value))
    throw definitionError(
      `${label} must be a JSON object`,
      `restore ${SETTINGS_DEFINITION_FILE} from the template`,
    );
  return Object.fromEntries(Object.entries(value));
}

function sectionReader(object: Record<string, unknown>, section: string) {
  return {
    bool(key: string): boolean {
      const value = object[key];
      if (typeof value !== "boolean")
        throw definitionError(
          `${section}.${key} must be a boolean`,
          `set ${section}.${key} to true or false`,
        );
      return value;
    },
    str(key: string): string {
      const value = object[key];
      if (typeof value !== "string" || value.trim() === "")
        throw definitionError(
          `${section}.${key} must be a non-empty string`,
          `set ${section}.${key}`,
        );
      return value;
    },
    int(key: string): number {
      const value = object[key];
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 0
      )
        throw definitionError(
          `${section}.${key} must be a non-negative integer`,
          `set ${section}.${key}`,
        );
      return value;
    },
    feature(key: string): FeatureState {
      const value = object[key];
      if (value !== "enabled" && value !== "disabled")
        throw definitionError(
          `${section}.${key} must be "enabled" or "disabled"`,
          `update ${section}.${key}`,
        );
      return value;
    },
    permission(key: string): WorkflowPermission {
      const value = object[key];
      if (value !== "read" && value !== "write")
        throw definitionError(
          `${section}.${key} must be "read" or "write"`,
          `set ${section}.${key} to "read" or "write"`,
        );
      return value;
    },
  };
}

function requireStringList(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw definitionError(
      `${label} must be an array of strings`,
      `fix ${label}`,
    );
  return value.filter((item): item is string => typeof item === "string");
}

function requireArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value))
    throw definitionError(`${label} must be an array`, `fix ${label}`);
  return Array.from<unknown>(value);
}

function parseSettingsDefinition(raw: unknown): SettingsDefinition {
  const root = recordObject(raw, SETTINGS_DEFINITION_FILE);
  const rulesetObj = recordObject(root["ruleset"], "ruleset");
  const conditions = recordObject(
    rulesetObj["conditions"],
    "ruleset.conditions",
  );
  const refName = recordObject(
    conditions["ref_name"],
    "ruleset.conditions.ref_name",
  );
  const prObj = recordObject(
    rulesetObj["pull_request"],
    "ruleset.pull_request",
  );
  const repo = sectionReader(
    recordObject(root["repository"], "repository"),
    "repository",
  );
  const security = sectionReader(
    recordObject(root["security"], "security"),
    "security",
  );
  const actions = sectionReader(
    recordObject(root["actions"], "actions"),
    "actions",
  );
  const ruleset = sectionReader(rulesetObj, "ruleset");
  const pr = sectionReader(prObj, "ruleset.pull_request");
  const copilot = sectionReader(
    recordObject(
      rulesetObj["copilot_code_review"],
      "ruleset.copilot_code_review",
    ),
    "ruleset.copilot_code_review",
  );

  return {
    repository: {
      allow_merge_commit: repo.bool("allow_merge_commit"),
      allow_squash_merge: repo.bool("allow_squash_merge"),
      allow_rebase_merge: repo.bool("allow_rebase_merge"),
      allow_auto_merge: repo.bool("allow_auto_merge"),
      delete_branch_on_merge: repo.bool("delete_branch_on_merge"),
      allow_update_branch: repo.bool("allow_update_branch"),
      merge_commit_title: repo.str("merge_commit_title"),
      merge_commit_message: repo.str("merge_commit_message"),
      has_wiki: repo.bool("has_wiki"),
      has_projects: repo.bool("has_projects"),
      secret_scanning: repo.feature("secret_scanning"),
      secret_scanning_push_protection: repo.feature(
        "secret_scanning_push_protection",
      ),
    },
    security: {
      automated_security_fixes: security.bool("automated_security_fixes"),
      private_vulnerability_reporting: security.bool(
        "private_vulnerability_reporting",
      ),
    },
    actions: {
      default_workflow_permissions: actions.permission(
        "default_workflow_permissions",
      ),
      can_approve_pull_request_reviews: actions.bool(
        "can_approve_pull_request_reviews",
      ),
      fork_pr_contributor_approval: actions.str("fork_pr_contributor_approval"),
      artifact_and_log_retention_days: actions.int(
        "artifact_and_log_retention_days",
      ),
    },
    ruleset: {
      name: ruleset.str("name"),
      target: ruleset.str("target"),
      enforcement: ruleset.str("enforcement"),
      bypass_actors: requireArray(
        rulesetObj["bypass_actors"],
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
      required_status_checks_integration_id: ruleset.int(
        "required_status_checks_integration_id",
      ),
      strict_required_status_checks_policy: ruleset.bool(
        "strict_required_status_checks_policy",
      ),
      do_not_enforce_on_create: ruleset.bool("do_not_enforce_on_create"),
      pull_request: {
        allowed_merge_methods: requireStringList(
          prObj["allowed_merge_methods"],
          "ruleset.pull_request.allowed_merge_methods",
        ),
        dismiss_stale_reviews_on_push: pr.bool("dismiss_stale_reviews_on_push"),
        require_code_owner_review: pr.bool("require_code_owner_review"),
        require_last_push_approval: pr.bool("require_last_push_approval"),
        required_approving_review_count: pr.int(
          "required_approving_review_count",
        ),
        required_review_thread_resolution: pr.bool(
          "required_review_thread_resolution",
        ),
        required_reviewers: requireArray(
          prObj["required_reviewers"],
          "ruleset.pull_request.required_reviewers",
        ),
      },
      copilot_code_review: {
        review_draft_pull_requests: copilot.bool("review_draft_pull_requests"),
        review_on_push: copilot.bool("review_on_push"),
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

function workflowError(detail: string, repair: string): Error {
  return new Error(
    `${HOSTED_CHECK_WORKFLOW_FILE}: ${detail}. Repair: ${repair} in ${HOSTED_CHECK_WORKFLOW_FILE} before running repo-settings.`,
  );
}

function matrixEntryObjects(
  value: unknown,
  jobId: string,
  field: "include" | "exclude",
): readonly Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value))
    throw workflowError(
      `job ${JSON.stringify(jobId)} strategy.matrix.${field} must be a YAML list`,
      `replace dynamic or malformed strategy.matrix.${field}`,
    );
  const entries: Record<string, unknown>[] = [];
  for (const item of value) {
    if (!isPlainRecord(item))
      throw workflowError(
        `job ${JSON.stringify(jobId)} strategy.matrix.${field} entries must be YAML mappings`,
        `fix strategy.matrix.${field}`,
      );
    entries.push(Object.fromEntries(Object.entries(item)));
  }
  return entries;
}

function matrixValueText(value: unknown): string {
  return typeof value === "object" && value !== null
    ? JSON.stringify(value)
    : String(value);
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
  jobId: string,
): readonly (readonly [string, readonly unknown[]])[] {
  const axes: [string, readonly unknown[]][] = [];
  for (const [axis, values] of Object.entries(matrix)) {
    if (axis === "include" || axis === "exclude") continue;
    if (!Array.isArray(values) || values.length === 0)
      throw workflowError(
        `job ${JSON.stringify(jobId)} strategy.matrix.${axis} must be a non-empty list`,
        `replace dynamic or empty strategy.matrix.${axis}`,
      );
    axes.push([axis, Array.from<unknown>(values)]);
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

type MatrixRow = {
  readonly values: Record<string, unknown>;
  readonly original: boolean;
};

function matchesOriginalAxes(
  combo: Record<string, unknown>,
  addition: Record<string, unknown>,
  axisNames: readonly string[],
): boolean {
  const axisKeys = axisNames.filter((axis) => Object.hasOwn(addition, axis));
  return axisKeys.every(
    (axis) =>
      Object.hasOwn(combo, axis) &&
      matrixValueText(combo[axis]) === matrixValueText(addition[axis]),
  );
}

function applyMatrixIncludes(
  combos: Record<string, unknown>[],
  includes: readonly Record<string, unknown>[],
  axisNames: readonly string[],
): readonly MatrixRow[] {
  const originalRows: MatrixRow[] = combos.map((combo) => ({
    values: { ...combo },
    original: true,
  }));
  const addedRows: MatrixRow[] = [];
  for (const addition of includes) {
    const matching = originalRows.filter((row) =>
      matchesOriginalAxes(row.values, addition, axisNames),
    );
    if (matching.length === 0) {
      addedRows.push({ values: { ...addition }, original: false });
      continue;
    }
    for (const row of matching) {
      for (const [key, value] of Object.entries(addition)) {
        row.values[key] = value;
      }
    }
  }
  return [...originalRows, ...addedRows];
}

function formatMatrixJobName(
  baseName: string,
  row: MatrixRow,
  axisNames: readonly string[],
): string {
  const combo = row.values;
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
  const extraValues = row.original
    ? []
    : Object.entries(combo)
        .filter(([key]) => !axisNames.includes(key))
        .map(([, value]) => matrixValueText(value));
  const values =
    baseValues.length > 0 || extraValues.length > 0
      ? [...baseValues, ...extraValues]
      : Object.values(combo).map((value) => matrixValueText(value));
  return values.length === 0 ? baseName : `${baseName} (${values.join(", ")})`;
}

function expandJobContexts(jobId: string, job: unknown): readonly string[] {
  const customName = ownField(job, "name");
  const baseName =
    typeof customName === "string" && customName.trim() !== ""
      ? customName.trim()
      : jobId;
  const strategy = ownField(job, "strategy");
  if (strategy === undefined) return [baseName];
  if (!isPlainRecord(strategy))
    throw workflowError(
      `job ${JSON.stringify(jobId)} strategy must be a YAML mapping`,
      "fix strategy",
    );
  const matrix = ownField(strategy, "matrix");
  if (matrix === undefined) return [baseName];
  if (!isPlainRecord(matrix))
    throw workflowError(
      `job ${JSON.stringify(jobId)} strategy.matrix cannot be resolved statically`,
      "define a static strategy.matrix mapping",
    );
  const matrixRecord = Object.fromEntries(Object.entries(matrix));
  const axes = matrixAxes(matrixRecord, jobId);
  const excludes = matrixEntryObjects(
    matrixRecord["exclude"],
    jobId,
    "exclude",
  );
  const includes = matrixEntryObjects(
    matrixRecord["include"],
    jobId,
    "include",
  );
  if (axes.length === 0 && includes.length === 0)
    throw workflowError(
      `job ${JSON.stringify(jobId)} strategy.matrix defines no axes or include entries`,
      "add matrix axes or include entries",
    );
  const baseCombos = axes.length > 0 ? matrixBaseCombinations(axes) : [];
  const filtered = baseCombos.filter(
    (combo) => !excludes.some((rule) => matchesAllEntries(combo, rule)),
  );
  const axisNames = axes.map(([axis]) => axis);
  const finalRows = applyMatrixIncludes(filtered, includes, axisNames);
  return finalRows.map((row) => formatMatrixJobName(baseName, row, axisNames));
}

export function workflowChecks(workflowText: string): readonly string[] {
  const parsed: unknown = Bun.YAML.parse(workflowText);
  const jobs = ownField(parsed, "jobs");
  if (!isPlainRecord(jobs))
    throw workflowError("has no jobs map", "define jobs");
  const contexts: string[] = [];
  for (const [jobId, job] of Object.entries(jobs)) {
    if (!isPlainRecord(job))
      throw workflowError(
        `job ${JSON.stringify(jobId)} must be a YAML mapping`,
        `fix or remove job ${JSON.stringify(jobId)}`,
      );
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
  const { ruleset } = definition;
  const { pull_request: pr, copilot_code_review: copilot } = ruleset;
  const checks = [...checkContexts].sort(compareText).map((context) => ({
    context,
    integration_id: ruleset.required_status_checks_integration_id,
  }));
  const rules: RulesetRule[] = [
    {
      type: "copilot_code_review",
      parameters: {
        review_draft_pull_requests: copilot.review_draft_pull_requests,
        review_on_push: copilot.review_on_push,
      },
    },
    { type: "deletion" },
    { type: "non_fast_forward" },
    {
      type: "pull_request",
      parameters: {
        allowed_merge_methods: [...pr.allowed_merge_methods].sort(compareText),
        dismiss_stale_reviews_on_push: pr.dismiss_stale_reviews_on_push,
        require_code_owner_review: pr.require_code_owner_review,
        require_last_push_approval: pr.require_last_push_approval,
        required_approving_review_count: pr.required_approving_review_count,
        required_review_thread_resolution: pr.required_review_thread_resolution,
        required_reviewers: [...pr.required_reviewers],
      },
    },
    {
      type: "required_status_checks",
      parameters: {
        do_not_enforce_on_create: ruleset.do_not_enforce_on_create,
        strict_required_status_checks_policy:
          ruleset.strict_required_status_checks_policy,
        required_status_checks: checks,
      },
    },
  ];
  return {
    name: ruleset.name,
    target: ruleset.target,
    enforcement: ruleset.enforcement,
    bypass_actors: [...ruleset.bypass_actors],
    conditions: {
      ref_name: {
        include: [...ruleset.conditions.ref_name.include],
        exclude: [...ruleset.conditions.ref_name.exclude],
      },
    },
    rules,
  };
}
