import {
  type SeamResult,
  type SettingsSeam,
  type RepositoryTarget,
} from "./github-seam.ts";
import {
  mergeConflictError,
  ownField,
  readSettingsDefinition,
  readWorkflowChecks,
  readText,
  unknownList,
  type SettingsDefinition,
} from "./settings-definition.ts";
import {
  compareSettings,
  readRepositoryFields,
  formatDriftLine,
  rulesetRecord,
  type LiveRepositoryState,
  type SettingsDrift,
  type SettingsPlan,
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

export type PlanOutcome =
  | {
      readonly ok: true;
      readonly plan: SettingsPlan;
      readonly slug: RepositoryTarget;
    }
  | SettingsRefusal;

export type ApplyOutcome =
  | {
      readonly ok: true;
      readonly applied: number;
      readonly plan: SettingsPlan;
      readonly slug: RepositoryTarget;
    }
  | SettingsRefusal;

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

function repoBase(slug: RepositoryTarget): string {
  return `/repos/${slug.repositoryOwner}/${slug.name}`;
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

async function readRulesetByName(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  definition: SettingsDefinition,
  isPrivate: boolean,
): Promise<RulesetLookup> {
  const base = repoBase(slug);
  const rulesetsResponse = await seam.request(
    "GET",
    `${base}/rulesets?includes_parents=false`,
  );
  if (rulesetsResponse.status !== 200)
    return rulesetsListError(slug, rulesetsResponse, isPrivate);

  const repoRulesets = unknownList(rulesetsResponse.body).filter((entry) => {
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

async function readSecondarySettings(
  seam: SettingsSeam,
  base: string,
  defaultBranch: string,
) {
  const [autoFixes, pvr, workflowPerms, forkApproval, retention, checkRuns] =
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
      seam.request("GET", `${base}/commits/${defaultBranch}/check-runs`),
    ]);

  const recentChecks = unknownList(ownField(checkRuns.body, "check_runs"))
    .map((run) => ownField(run, "name"))
    .filter((name): name is string => typeof name === "string");

  return {
    security: {
      automated_security_fixes:
        autoFixes.status === 200 &&
        ownField(autoFixes.body, "enabled") === true,
      private_vulnerability_reporting:
        pvr.status === 200 && ownField(pvr.body, "enabled") === true,
    },
    actions: {
      default_workflow_permissions: readText(
        ownField(workflowPerms.body, "default_workflow_permissions"),
      ),
      can_approve_pull_request_reviews:
        ownField(workflowPerms.body, "can_approve_pull_request_reviews") ===
        true,
      fork_pr_contributor_approval: readText(
        ownField(forkApproval.body, "approval_policy"),
      ),
      artifact_and_log_retention_days: Number(
        ownField(retention.body, "days") ?? 0,
      ),
    },
    recentChecks,
  };
}

async function readLiveSettings(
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
    return {
      ok: false,
      kind: "unreadable-field",
      message: `Cannot read repository fields (${extracted.unreadableFields.join(", ")}) on ${slug.repositoryOwner}/${slug.name}: token needs admin or Contents read.`,
      repair: `sign in as an account with admin or Contents read on ${slug.repositoryOwner}/${slug.name}, then rerun bun run repo-settings.`,
    };

  const admin =
    ownField(ownField(repoResponse.body, "permissions"), "admin") === true;
  const isPrivate = ownField(repoResponse.body, "private") === true;
  const defaultBranch = readText(
    ownField(repoResponse.body, "default_branch"),
    "main",
  );

  const ruleset = await readRulesetByName(seam, slug, definition, isPrivate);
  if (!ruleset.ok) return ruleset;

  const secondary = await readSecondarySettings(seam, base, defaultBranch);
  return {
    ok: true,
    live: {
      defaultBranch,
      isPrivate,
      admin,
      repository: extracted.fields,
      ...secondary,
      matchedRulesetId: ruleset.matchedRulesetId,
      liveRuleset: ruleset.liveRuleset,
      candidateRulesets: ruleset.candidateRulesets,
    },
  };
}

export async function planRepositorySettings(
  root: string,
  seam: SettingsSeam,
  slug: RepositoryTarget,
): Promise<PlanOutcome> {
  let definition: SettingsDefinition;
  let checkContexts: readonly string[];
  try {
    definition = readSettingsDefinition(root);
    checkContexts = readWorkflowChecks(root);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      kind: "invalid-definition",
      message,
      repair:
        "fix repository-settings.json and .github/workflows/ci.yml, then rerun bun run repo-settings --plan.",
    };
  }

  const conflict = mergeConflictError(definition);
  if (conflict !== undefined)
    return {
      ok: false,
      kind: "merge-method-conflict",
      message: conflict,
      repair:
        "align repository merge methods with ruleset.pull_request.allowed_merge_methods in repository-settings.json.",
    };

  const live = await readLiveSettings(seam, slug, definition);
  if (!live.ok) return live;
  const plan = compareSettings(live.live, definition, checkContexts);
  return { ok: true, plan, slug };
}

function writeFailure(
  slug: RepositoryTarget,
  action: string,
  response: SeamResult,
): SettingsRefusal {
  if (response.status === 403 || response.status === 404)
    return {
      ok: false,
      kind: "not-admin",
      message: `${action} on ${slug.repositoryOwner}/${slug.name} was refused (HTTP ${String(response.status)}): ${response.message ?? "insufficient permissions"}.`,
      repair: `sign in as an account with admin on ${slug.repositoryOwner}/${slug.name}, then rerun bun run repo-settings --apply.`,
    };
  return {
    ok: false,
    kind: "api-failed",
    message: `${action} failed (HTTP ${String(response.status)}): ${response.message ?? "unknown error"}.`,
    repair: `resolve the GitHub API error on ${slug.repositoryOwner}/${slug.name} and rerun bun run repo-settings --apply.`,
  };
}

async function applyWrite(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  method: "PATCH" | "POST" | "PUT" | "DELETE",
  endpoint: string,
  payload?: unknown,
): Promise<SettingsRefusal | undefined> {
  const res = await seam.request(method, endpoint, payload);
  return res.status >= 200 && res.status < 300
    ? undefined
    : writeFailure(slug, `${method} ${endpoint}`, res);
}

async function applyPlannedWrites(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  definition: SettingsDefinition,
  plan: SettingsPlan,
): Promise<SettingsRefusal | undefined> {
  const base = repoBase(slug);
  const changedFields = new Set(plan.differences.map((diff) => diff.field));
  const writes: readonly (readonly [
    boolean,
    "PATCH" | "POST" | "PUT" | "DELETE",
    string,
    unknown?,
  ])[] = [
    [
      plan.differences.some((diff) => diff.area === "repository"),
      "PATCH",
      base,
      {
        allow_merge_commit: definition.repository.allow_merge_commit,
        allow_squash_merge: definition.repository.allow_squash_merge,
        allow_rebase_merge: definition.repository.allow_rebase_merge,
        allow_auto_merge: definition.repository.allow_auto_merge,
        delete_branch_on_merge: definition.repository.delete_branch_on_merge,
        allow_update_branch: definition.repository.allow_update_branch,
        merge_commit_title: definition.repository.merge_commit_title,
        merge_commit_message: definition.repository.merge_commit_message,
        has_wiki: definition.repository.has_wiki,
        has_projects: definition.repository.has_projects,
        security_and_analysis: {
          secret_scanning: { status: definition.repository.secret_scanning },
          secret_scanning_push_protection: {
            status: definition.repository.secret_scanning_push_protection,
          },
        },
      },
    ],
    [
      changedFields.has("security.automated_security_fixes"),
      definition.security.automated_security_fixes ? "PUT" : "DELETE",
      `${base}/automated-security-fixes`,
    ],
    [
      changedFields.has("security.private_vulnerability_reporting"),
      definition.security.private_vulnerability_reporting ? "PUT" : "DELETE",
      `${base}/private-vulnerability-reporting`,
    ],
    [
      changedFields.has("actions.default_workflow_permissions") ||
        changedFields.has("actions.can_approve_pull_request_reviews"),
      "PUT",
      `${base}/actions/permissions/workflow`,
      {
        default_workflow_permissions:
          definition.actions.default_workflow_permissions,
        can_approve_pull_request_reviews:
          definition.actions.can_approve_pull_request_reviews,
      },
    ],
    [
      changedFields.has("actions.fork_pr_contributor_approval"),
      "PUT",
      `${base}/actions/permissions/fork-pr-contributor-approval`,
      { approval_policy: definition.actions.fork_pr_contributor_approval },
    ],
    [
      changedFields.has("actions.artifact_and_log_retention_days"),
      "PUT",
      `${base}/actions/permissions/artifact-and-log-retention`,
      { days: definition.actions.artifact_and_log_retention_days },
    ],
    [
      plan.rulesetAction === "create",
      "POST",
      `${base}/rulesets`,
      plan.wantedRuleset,
    ],
    [
      plan.rulesetAction === "update" && plan.matchedRulesetId !== undefined,
      "PUT",
      `${base}/rulesets/${String(plan.matchedRulesetId ?? 0)}`,
      plan.wantedRuleset,
    ],
  ];

  for (const [needed, method, endpoint, payload] of writes) {
    if (!needed) continue;
    const failure = await applyWrite(seam, slug, method, endpoint, payload);
    if (failure !== undefined) return failure;
  }
  return undefined;
}

export async function applyRepositorySettings(
  root: string,
  seam: SettingsSeam,
  slug: RepositoryTarget,
): Promise<ApplyOutcome> {
  const planned = await planRepositorySettings(root, seam, slug);
  if (!planned.ok) return planned;
  const { plan } = planned;

  if (!plan.admin) {
    return {
      ok: false,
      kind: "not-admin",
      message: `Account lacks admin permission on ${slug.repositoryOwner}/${slug.name}; no settings were changed.`,
      repair: `sign in as an account with admin on ${slug.repositoryOwner}/${slug.name}, then rerun bun run repo-settings --apply.`,
    };
  }

  if (plan.differences.length === 0)
    return { ok: true, applied: 0, plan, slug };

  const definition = readSettingsDefinition(root);
  const writeError = await applyPlannedWrites(seam, slug, definition, plan);
  if (writeError !== undefined) return writeError;

  const readBack = await planRepositorySettings(root, seam, slug);
  if (!readBack.ok) return readBack;
  if (readBack.plan.differences.length > 0) {
    const remainingText = readBack.plan.differences
      .map(formatDriftLine)
      .join("; ");
    return {
      ok: false,
      kind: "readback-mismatch",
      message: `Settings read-back after apply still found ${String(readBack.plan.differences.length)} difference(s): ${remainingText}.`,
      repair:
        "inspect the repository settings on GitHub to see why the write did not stick, then rerun bun run repo-settings --plan.",
      remaining: readBack.plan.differences,
    };
  }

  return {
    ok: true,
    applied: plan.differences.length,
    plan: readBack.plan,
    slug,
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
    const detail: unknown =
      detailResponse.status === 200 ? detailResponse.body : suite;
    const evaluations = unknownList(ownField(detail, "rule_evaluations"))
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
