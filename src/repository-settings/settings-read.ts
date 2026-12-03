import {
  type RepositoryTarget,
  type SeamResult,
  type SettingsSeam,
} from "./github-seam.ts";
import {
  ownField,
  readText,
  type SettingsDefinition,
  unknownList,
  type WorkflowPermission,
} from "./settings-definition.ts";
import {
  type LiveRepositoryState,
  checkLiveRuleset,
  readRepositoryFields,
  rulesetRecord,
  type SettingsDrift,
} from "./settings-drift.ts";

export type SettingsRefusalKind =
  | "not-authenticated"
  | "not-admin"
  | "plan-limit"
  | "duplicate-ruleset"
  | "unreadable-field"
  | "merge-method-conflict"
  | "readback-mismatch"
  | "rule-suites-forbidden"
  | "invalid-definition"
  | "api-failed";

export type SettingsRefusal = {
  readonly ok: false;
  readonly kind: SettingsRefusalKind;
  readonly message: string;
  readonly repair: string;
  readonly remaining?: readonly SettingsDrift[];
};

export type RuleSuiteReport = {
  readonly id: number;
  readonly ref: string;
  readonly actor: string;
  readonly result: string;
  readonly evaluations: readonly {
    readonly ruleType: string;
    readonly rulesetName: string;
    readonly result: string;
    readonly enforcement: string;
  }[];
};

export type RuleSuiteOutcome =
  | {
      readonly ok: true;
      readonly slug: RepositoryTarget;
      readonly suites: readonly RuleSuiteReport[];
    }
  | SettingsRefusal;

export function repoBase(slug: RepositoryTarget): string {
  return `/repos/${slug.repositoryOwner}/${slug.name}`;
}

function isAuthError(response: SeamResult): boolean {
  if (response.status === 401) return true;
  const text = (response.message ?? "").toLowerCase();
  return (
    text.includes("not logged into") ||
    text.includes("gh auth login") ||
    text.includes("bad credentials") ||
    text.includes("authentication")
  );
}

function isPlanLimitError(response: SeamResult, isPrivate: boolean): boolean {
  const text = (response.message ?? "").toLowerCase();
  if (
    text.includes("upgrade to github pro") ||
    text.includes("make this repository public") ||
    text.includes("plan")
  )
    return true;
  return isPrivate && response.status === 403 && text.includes("ruleset");
}

function sameTargetAndConditions(
  candidate: Record<string, unknown>,
  definition: SettingsDefinition,
): boolean {
  const normalised = rulesetRecord(candidate);
  const include = ownField(
    ownField(normalised["conditions"], "ref_name"),
    "include",
  );
  if (
    normalised["target"] !== definition.ruleset.target ||
    !Array.isArray(include)
  )
    return false;
  return definition.ruleset.conditions.ref_name.include.every((item) =>
    include.includes(item),
  );
}

function unreadableFieldsRefusal(
  slug: RepositoryTarget,
  fields: readonly string[],
): SettingsRefusal {
  return {
    ok: false,
    kind: "unreadable-field",
    message: `Cannot read repository settings fields (${fields.join(", ")}) on ${slug.repositoryOwner}/${slug.name}: token needs admin or Contents read.`,
    repair: `sign in as an account with admin or Contents read on ${slug.repositoryOwner}/${slug.name}, then rerun bun run repo-settings.`,
  };
}

type RulesetLookup =
  | {
      readonly ok: true;
      readonly matchedRulesetId: number | undefined;
      readonly liveRuleset: Record<string, unknown> | undefined;
      readonly candidateRulesets: readonly {
        readonly id: number;
        readonly name: string;
      }[];
    }
  | SettingsRefusal;

async function readSingleRulesetDetail(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  id: number,
): Promise<RulesetLookup> {
  const base = repoBase(slug);
  const detail = await seam.request(
    "GET",
    `${base}/rulesets/${String(id)}?includes_parents=false`,
  );
  if (
    detail.status !== 200 ||
    typeof detail.body !== "object" ||
    detail.body === null ||
    Array.isArray(detail.body)
  )
    return {
      ok: false,
      kind: "api-failed",
      message: `GET ${base}/rulesets/${String(id)} failed (HTTP ${String(detail.status)}): ${detail.message ?? "unknown error"}.`,
      repair: `check ruleset read permissions on ${slug.repositoryOwner}/${slug.name} and rerun bun run repo-settings.`,
    };
  const unreadable = checkLiveRuleset(detail.body);
  if (unreadable.length > 0) return unreadableFieldsRefusal(slug, unreadable);
  return {
    ok: true,
    matchedRulesetId: id,
    liveRuleset: Object.fromEntries(Object.entries(detail.body)),
    candidateRulesets: [],
  };
}

function rulesetsListError(
  slug: RepositoryTarget,
  response: SeamResult,
  isPrivate: boolean,
): SettingsRefusal {
  if (isPlanLimitError(response, isPrivate))
    return {
      ok: false,
      kind: "plan-limit",
      message: `Rulesets are unavailable on private repository ${slug.repositoryOwner}/${slug.name}: GitHub Free private repositories do not support repository rulesets (${response.message ?? "plan limit"}).`,
      repair:
        "upgrade to GitHub Pro, Team or Enterprise, or make the repository public before running repo-settings.",
    };
  return {
    ok: false,
    kind: "api-failed",
    message: `GET ${repoBase(slug)}/rulesets failed (HTTP ${String(response.status)}): ${response.message ?? "unknown error"}.`,
    repair: `check repository permissions on ${slug.repositoryOwner}/${slug.name} and rerun bun run repo-settings.`,
  };
}

async function findCandidateRulesets(
  seam: SettingsSeam,
  base: string,
  repoRulesets: readonly unknown[],
  definition: SettingsDefinition,
): Promise<readonly { readonly id: number; readonly name: string }[]> {
  const candidates: { id: number; name: string }[] = [];
  for (const summary of repoRulesets) {
    const id = Number(ownField(summary, "id"));
    const name = readText(ownField(summary, "name"));
    const detail = await seam.request(
      "GET",
      `${base}/rulesets/${String(id)}?includes_parents=false`,
    );
    if (
      detail.status === 200 &&
      typeof detail.body === "object" &&
      detail.body !== null &&
      !Array.isArray(detail.body) &&
      sameTargetAndConditions(
        Object.fromEntries(Object.entries(detail.body)),
        definition,
      )
    )
      candidates.push({ id, name });
  }
  return candidates;
}

const rulesetsPerPage = 100;
const maxRulesetPages = 50;

function isValidRulesetSummary(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry))
    return false;
  const id = ownField(entry, "id");
  const name = ownField(entry, "name");
  const sourceType = ownField(entry, "source_type");
  return (
    typeof id === "number" &&
    Number.isSafeInteger(id) &&
    typeof name === "string" &&
    (sourceType === undefined || typeof sourceType === "string")
  );
}

async function readAllRulesetSummaries(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  isPrivate: boolean,
): Promise<
  | { readonly ok: true; readonly summaries: readonly unknown[] }
  | SettingsRefusal
> {
  const base = repoBase(slug);
  const allSummaries: unknown[] = [];
  for (let page = 1; page <= maxRulesetPages; page += 1) {
    const response = await seam.request(
      "GET",
      `${base}/rulesets?includes_parents=false&per_page=${String(rulesetsPerPage)}&page=${String(page)}`,
    );
    if (response.status !== 200)
      return rulesetsListError(slug, response, isPrivate);
    if (!Array.isArray(response.body))
      return unreadableFieldsRefusal(slug, ["rulesets"]);
    const entries = Array.from<unknown>(response.body);
    if (entries.some((entry) => !isValidRulesetSummary(entry)))
      return unreadableFieldsRefusal(slug, ["rulesets"]);
    allSummaries.push(...entries);
    if (entries.length < rulesetsPerPage)
      return { ok: true, summaries: allSummaries };
  }
  return unreadableFieldsRefusal(slug, ["rulesets"]);
}

async function readRulesetByName(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  definition: SettingsDefinition,
  isPrivate: boolean,
): Promise<RulesetLookup> {
  const base = repoBase(slug);
  const listed = await readAllRulesetSummaries(seam, slug, isPrivate);
  if (!listed.ok) return listed;

  const repoRulesets = listed.summaries.filter((entry) => {
    const sourceType = ownField(entry, "source_type");
    return sourceType === undefined || sourceType === "Repository";
  });
  const matched = repoRulesets.filter(
    (entry) => ownField(entry, "name") === definition.ruleset.name,
  );
  if (matched.length > 1) {
    const ids = matched
      .map((entry) => String(ownField(entry, "id")))
      .join(", ");
    return {
      ok: false,
      kind: "duplicate-ruleset",
      message: `Found ${String(matched.length)} rulesets named ${JSON.stringify(definition.ruleset.name)} on ${slug.repositoryOwner}/${slug.name} (ids: ${ids}).`,
      repair: `remove or rename the duplicate rulesets (${ids}) on ${slug.repositoryOwner}/${slug.name}, then rerun bun run repo-settings.`,
    };
  }
  if (matched.length === 1)
    return await readSingleRulesetDetail(
      seam,
      slug,
      Number(ownField(matched[0], "id")),
    );
  const candidateRulesets = await findCandidateRulesets(
    seam,
    base,
    repoRulesets,
    definition,
  );
  return {
    ok: true,
    matchedRulesetId: undefined,
    liveRuleset: undefined,
    candidateRulesets,
  };
}

type SecondarySettingsOutcome =
  | {
      readonly ok: true;
      readonly security: LiveRepositoryState["security"];
      readonly actions: LiveRepositoryState["actions"];
      readonly recentChecks: readonly string[];
    }
  | SettingsRefusal;

function readEndpointField<T>(
  response: SeamResult,
  key: string,
  fieldName: string,
  unreadable: string[],
  fallback: T,
  check: (value: unknown) => value is T,
): T {
  if (response.status === 200) {
    const value = ownField(response.body, key);
    if (check(value)) return value;
  }
  unreadable.push(fieldName);
  return fallback;
}

const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";
const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";
const isNonNegativeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isWorkflowPermission = (value: unknown): value is WorkflowPermission =>
  value === "read" || value === "write";

function checkRunNames(response: SeamResult): readonly string[] | undefined {
  if (response.status !== 200) return undefined;
  const runs = ownField(response.body, "check_runs");
  if (!Array.isArray(runs)) return undefined;
  return runs
    .map((run) => ownField(run, "name"))
    .filter((name): name is string => typeof name === "string");
}

function recentPullRequestShas(
  response: SeamResult,
): readonly string[] | undefined {
  if (response.status !== 200 || !Array.isArray(response.body))
    return undefined;
  const shas: string[] = [];
  for (const pull of unknownList(response.body)) {
    const sha = ownField(ownField(pull, "head"), "sha");
    if (typeof sha === "string" && sha.trim() !== "" && !shas.includes(sha)) {
      shas.push(sha);
      if (shas.length >= 3) break;
    }
  }
  return shas;
}

async function readRecentChecks(
  seam: SettingsSeam,
  base: string,
  defaultBranch: string,
  unreadable: string[],
): Promise<readonly string[]> {
  const [branchRuns, pullsResponse] = await Promise.all([
    seam.request("GET", `${base}/commits/${defaultBranch}/check-runs`),
    seam.request(
      "GET",
      `${base}/pulls?state=all&sort=updated&direction=desc&per_page=5`,
    ),
  ]);
  const names = new Set<string>();
  const defaultNames = checkRunNames(branchRuns);
  if (defaultNames === undefined) {
    unreadable.push("check_runs");
  } else {
    for (const name of defaultNames) names.add(name);
  }
  const pullShas = recentPullRequestShas(pullsResponse);
  if (pullShas === undefined) {
    unreadable.push("pulls");
    return [...names];
  }
  const pullResponses = await Promise.all(
    pullShas.map((sha) =>
      seam.request("GET", `${base}/commits/${sha}/check-runs`),
    ),
  );
  for (const response of pullResponses) {
    const pullNames = checkRunNames(response);
    if (pullNames === undefined) {
      if (!unreadable.includes("check_runs")) unreadable.push("check_runs");
    } else {
      for (const name of pullNames) names.add(name);
    }
  }
  return [...names];
}

async function readSecondarySettings(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  base: string,
  defaultBranch: string,
): Promise<SecondarySettingsOutcome> {
  const [autoFixes, pvr, workflowPerms, forkApproval, retention] =
    await Promise.all([
      seam.request("GET", `${base}/automated-security-fixes`),
      seam.request("GET", `${base}/private-vulnerability-reporting`),
      seam.request("GET", `${base}/actions/permissions/workflow`),
      seam.request(
        "GET",
        `${base}/actions/permissions/fork-pr-contributor-approval`,
      ),
      seam.request(
        "GET",
        `${base}/actions/permissions/artifact-and-log-retention`,
      ),
    ]);

  const unreadable: string[] = [];
  const automatedSecurityFixes = readEndpointField(
    autoFixes,
    "enabled",
    "security.automated_security_fixes",
    unreadable,
    false,
    isBoolean,
  );
  const privateVulnerabilityReporting = readEndpointField(
    pvr,
    "enabled",
    "security.private_vulnerability_reporting",
    unreadable,
    false,
    isBoolean,
  );
  const defaultWorkflowPermissions = readEndpointField(
    workflowPerms,
    "default_workflow_permissions",
    "actions.default_workflow_permissions",
    unreadable,
    "read",
    isWorkflowPermission,
  );
  const canApprovePullRequestReviews = readEndpointField(
    workflowPerms,
    "can_approve_pull_request_reviews",
    "actions.can_approve_pull_request_reviews",
    unreadable,
    false,
    isBoolean,
  );
  const forkPrContributorApproval = readEndpointField(
    forkApproval,
    "approval_policy",
    "actions.fork_pr_contributor_approval",
    unreadable,
    "",
    isNonEmptyString,
  );
  const artifactAndLogRetentionDays = readEndpointField(
    retention,
    "days",
    "actions.artifact_and_log_retention_days",
    unreadable,
    0,
    isNonNegativeInteger,
  );
  const recentChecks = await readRecentChecks(
    seam,
    base,
    defaultBranch,
    unreadable,
  );

  if (unreadable.length > 0) return unreadableFieldsRefusal(slug, unreadable);

  return {
    ok: true,
    security: {
      automated_security_fixes: automatedSecurityFixes,
      private_vulnerability_reporting: privateVulnerabilityReporting,
    },
    actions: {
      default_workflow_permissions: defaultWorkflowPermissions,
      can_approve_pull_request_reviews: canApprovePullRequestReviews,
      fork_pr_contributor_approval: forkPrContributorApproval,
      artifact_and_log_retention_days: artifactAndLogRetentionDays,
    },
    recentChecks,
  };
}

export async function readLiveSettings(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  definition: SettingsDefinition,
): Promise<
  { readonly ok: true; readonly live: LiveRepositoryState } | SettingsRefusal
> {
  const base = repoBase(slug);
  const repoResponse = await seam.request("GET", base);
  if (repoResponse.status !== 200) {
    if (isAuthError(repoResponse))
      return {
        ok: false,
        kind: "not-authenticated",
        message: `GitHub authentication failed reading ${slug.repositoryOwner}/${slug.name}: ${repoResponse.message ?? "not signed in"}.`,
        repair: "run gh auth login, then rerun bun run repo-settings.",
      };
    return {
      ok: false,
      kind: "api-failed",
      message: `GET ${base} failed (HTTP ${String(repoResponse.status)}): ${repoResponse.message ?? "unknown error"}.`,
      repair: `check repository access for ${slug.repositoryOwner}/${slug.name} and rerun bun run repo-settings.`,
    };
  }

  const extracted = readRepositoryFields(repoResponse.body);
  if (!extracted.ok)
    return unreadableFieldsRefusal(slug, extracted.unreadableFields);

  const defaultBranchRaw = ownField(repoResponse.body, "default_branch");
  if (typeof defaultBranchRaw !== "string" || defaultBranchRaw.trim() === "")
    return unreadableFieldsRefusal(slug, ["default_branch"]);

  const admin =
    ownField(ownField(repoResponse.body, "permissions"), "admin") === true;
  const isPrivate = ownField(repoResponse.body, "private") === true;
  const defaultBranch = defaultBranchRaw;

  const ruleset = await readRulesetByName(seam, slug, definition, isPrivate);
  if (!ruleset.ok) return ruleset;

  const secondary = await readSecondarySettings(
    seam,
    slug,
    base,
    defaultBranch,
  );
  if (!secondary.ok) return secondary;
  return {
    ok: true,
    live: {
      defaultBranch,
      isPrivate,
      admin,
      repository: extracted.fields,
      security: secondary.security,
      actions: secondary.actions,
      recentChecks: secondary.recentChecks,
      matchedRulesetId: ruleset.matchedRulesetId,
      liveRuleset: ruleset.liveRuleset,
      candidateRulesets: ruleset.candidateRulesets,
    },
  };
}

export async function readRuleSuites(
  seam: SettingsSeam,
  slug: RepositoryTarget,
): Promise<RuleSuiteOutcome> {
  const base = repoBase(slug);
  const listResponse = await seam.request(
    "GET",
    `${base}/rulesets/rule-suites?rule_suite_result=fail`,
  );
  if (listResponse.status === 403)
    return {
      ok: false,
      kind: "rule-suites-forbidden",
      message: `Cannot read rule suites on ${slug.repositoryOwner}/${slug.name} (HTTP 403): ${listResponse.message ?? "forbidden"}.`,
      repair: `ask a repository admin on ${slug.repositoryOwner}/${slug.name} to inspect rule suites or grant read access.`,
    };
  if (listResponse.status !== 200)
    return {
      ok: false,
      kind: "api-failed",
      message: `GET ${base}/rulesets/rule-suites failed (HTTP ${String(listResponse.status)}): ${listResponse.message ?? "unknown error"}.`,
      repair: `check repository access on ${slug.repositoryOwner}/${slug.name} and rerun bun run repo-settings --explain.`,
    };

  const failedSuites = unknownList(listResponse.body).filter(
    (entry) => ownField(entry, "result") === "fail",
  );
  const explanations: RuleSuiteReport[] = [];

  for (const suite of failedSuites) {
    const id = Number(ownField(suite, "id") ?? 0);
    const detailResponse = await seam.request(
      "GET",
      `${base}/rulesets/rule-suites/${String(id)}`,
    );
    if (detailResponse.status === 403)
      return {
        ok: false,
        kind: "rule-suites-forbidden",
        message: `Cannot read rule suite ${String(id)} on ${slug.repositoryOwner}/${slug.name} (HTTP 403): ${detailResponse.message ?? "forbidden"}.`,
        repair: `ask a repository admin on ${slug.repositoryOwner}/${slug.name} to inspect rule suites or grant read access.`,
      };
    if (detailResponse.status !== 200)
      return {
        ok: false,
        kind: "api-failed",
        message: `GET ${base}/rulesets/rule-suites/${String(id)} failed (HTTP ${String(detailResponse.status)}): ${detailResponse.message ?? "unknown error"}.`,
        repair: `check repository access on ${slug.repositoryOwner}/${slug.name} and rerun bun run repo-settings --explain.`,
      };
    const rawEvaluations = ownField(detailResponse.body, "rule_evaluations");
    if (!Array.isArray(rawEvaluations))
      return unreadableFieldsRefusal(slug, [
        `rule_suites.${String(id)}.rule_evaluations`,
      ]);
    const detail = detailResponse.body;
    const evaluations = unknownList(rawEvaluations)
      .filter((item) => ownField(item, "result") === "fail")
      .map((item) => ({
        ruleType: readText(ownField(item, "rule_type"), "unknown"),
        rulesetName: readText(
          ownField(ownField(item, "rule_source"), "name"),
          "unknown",
        ),
        result: readText(ownField(item, "result"), "fail"),
        enforcement: readText(ownField(item, "enforcement"), "active"),
      }));
    explanations.push({
      id,
      ref: readText(ownField(detail, "ref"), readText(ownField(suite, "ref"))),
      actor: readText(
        ownField(detail, "actor_name"),
        readText(ownField(suite, "actor_name")),
      ),
      result: readText(ownField(detail, "result"), "fail"),
      evaluations,
    });
  }

  return { ok: true, slug, suites: explanations };
}
