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

export const repoBase = (slug: RepositoryTarget): string =>
  `/repos/${slug.repositoryOwner}/${slug.name}`;

const isMissingGhError = (response: SeamResult): boolean =>
  response.status === 0 &&
  /gh executable not found|executable not found in \$path: "gh"/i.test(
    response.message ?? "",
  );

function isAuthError(response: SeamResult): boolean {
  if (response.status === 401) return true;
  const text = (response.message ?? "").toLowerCase();
  return (
    text.includes("not logged into") ||
    text.includes("gh auth login") ||
    text.includes("gh_token") ||
    text.includes("github_token") ||
    text.includes("bad credentials") ||
    text.includes("authentication")
  );
}

const cleanDetail = (value: string | undefined, fallback: string) =>
  (value ?? fallback).replace(/\s+/g, " ").trim();

const refusal = (
  kind: SettingsRefusalKind,
  message: string,
  repair: string,
): SettingsRefusal => ({ ok: false, kind, message, repair });

function ghAccessRefusal(
  slug: RepositoryTarget,
  response: SeamResult,
): SettingsRefusal | undefined {
  if (isMissingGhError(response))
    return refusal(
      "api-failed",
      `GitHub CLI (gh) is not installed or not on PATH: ${cleanDetail(response.message, "gh not found")}.`,
      "install GitHub CLI (gh) and run gh auth login, then rerun bun run repo-settings.",
    );
  if (isAuthError(response))
    return refusal(
      "not-authenticated",
      `GitHub authentication failed reading ${repoLabel(slug)}: ${cleanDetail(response.message, "not signed in")}.`,
      "run gh auth login or set GH_TOKEN, then rerun bun run repo-settings.",
    );
  return undefined;
}

const isPlanLimitError = (
  response: SeamResult,
  isPrivate: boolean,
): boolean => {
  const text = (response.message ?? "").toLowerCase();
  return (
    /upgrade to github pro|make this repository public|plan/.test(text) ||
    (isPrivate && response.status === 403 && text.includes("ruleset"))
  );
};

function sameTargetAndConditions(
  candidate: Record<string, unknown>,
  definition: SettingsDefinition,
): boolean {
  const norm = rulesetRecord(candidate);
  const inc = ownField(ownField(norm["conditions"], "ref_name"), "include");
  return (
    norm["target"] === definition.ruleset.target &&
    Array.isArray(inc) &&
    definition.ruleset.conditions.ref_name.include.every((x) => inc.includes(x))
  );
}

function apiFailedRefusal(
  action: string,
  response: SeamResult,
  repair: string,
): SettingsRefusal {
  return refusal(
    "api-failed",
    `${action} failed (HTTP ${String(response.status)}): ${response.message ?? "unknown error"}.`,
    repair,
  );
}

const repoLabel = (slug: RepositoryTarget): string =>
  `${slug.repositoryOwner}/${slug.name}`;

function unreadableFieldsRefusal(
  slug: RepositoryTarget,
  fields: readonly string[],
): SettingsRefusal {
  const repo = repoLabel(slug);
  return refusal(
    "unreadable-field",
    `Cannot read repository settings fields (${fields.join(", ")}) on ${repo}: token needs admin or Contents read.`,
    `sign in as an account with admin or Contents read on ${repo}, then rerun bun run repo-settings.`,
  );
}

type RulesetCandidate = { readonly id: number; readonly name: string };

type RulesetLookup =
  | {
      readonly ok: true;
      readonly matchedRulesetId: number | undefined;
      readonly liveRuleset: Record<string, unknown> | undefined;
      readonly candidateRulesets: readonly RulesetCandidate[];
    }
  | SettingsRefusal;

const isRecordBody = (body: unknown): body is Record<string, unknown> =>
  typeof body === "object" && body !== null && !Array.isArray(body);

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
  if (detail.status !== 200 || !isRecordBody(detail.body))
    return apiFailedRefusal(
      `GET ${base}/rulesets/${String(id)}`,
      detail,
      `check ruleset read permissions on ${repoLabel(slug)} and rerun bun run repo-settings.`,
    );
  const unreadable = checkLiveRuleset(detail.body);
  if (unreadable.length > 0) return unreadableFieldsRefusal(slug, unreadable);
  return {
    ok: true,
    matchedRulesetId: id,
    liveRuleset: { ...detail.body },
    candidateRulesets: [],
  };
}

function rulesetsListError(
  slug: RepositoryTarget,
  response: SeamResult,
  isPrivate: boolean,
): SettingsRefusal {
  const repo = repoLabel(slug);
  if (isPlanLimitError(response, isPrivate))
    return refusal(
      "plan-limit",
      `Rulesets are unavailable on private repository ${repo}: GitHub Free private repositories do not support repository rulesets (${response.message ?? "plan limit"}).`,
      "upgrade to GitHub Pro, Team or Enterprise, or make the repository public before running repo-settings.",
    );
  return apiFailedRefusal(
    `GET ${repoBase(slug)}/rulesets`,
    response,
    `check repository permissions on ${repo} and rerun bun run repo-settings.`,
  );
}

async function findCandidateRulesets(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  base: string,
  repoRulesets: readonly unknown[],
  definition: SettingsDefinition,
): Promise<
  | { readonly ok: true; readonly candidates: readonly RulesetCandidate[] }
  | SettingsRefusal
> {
  const candidates: { id: number; name: string }[] = [];
  for (const summary of repoRulesets) {
    const id = Number(ownField(summary, "id"));
    const name = readText(ownField(summary, "name"));
    const detail = await seam.request(
      "GET",
      `${base}/rulesets/${String(id)}?includes_parents=false`,
    );
    if (detail.status !== 200)
      return apiFailedRefusal(
        `GET ${base}/rulesets/${String(id)}`,
        detail,
        `check ruleset read permissions on ${repoLabel(slug)} and rerun bun run repo-settings.`,
      );
    if (!isRecordBody(detail.body))
      return unreadableFieldsRefusal(slug, [`rulesets.${String(id)}`]);
    if (sameTargetAndConditions({ ...detail.body }, definition))
      candidates.push({ id, name });
  }
  return { ok: true, candidates };
}

const rulesetsPerPage = 100;
const maxRulesetPages = 50;

const isValidRulesetSummary = (entry: unknown): boolean =>
  isRecordBody(entry) &&
  typeof ownField(entry, "id") === "number" &&
  Number.isSafeInteger(ownField(entry, "id")) &&
  typeof ownField(entry, "name") === "string" &&
  (ownField(entry, "source_type") === undefined ||
    typeof ownField(entry, "source_type") === "string");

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
    const repo = repoLabel(slug);
    const ids = matched.map((e) => String(ownField(e, "id"))).join(", ");
    return refusal(
      "duplicate-ruleset",
      `Found ${String(matched.length)} rulesets named ${JSON.stringify(definition.ruleset.name)} on ${repo} (ids: ${ids}).`,
      `remove or rename the duplicate rulesets (${ids}) on ${repo}, then rerun bun run repo-settings.`,
    );
  }
  if (matched.length === 1)
    return await readSingleRulesetDetail(
      seam,
      slug,
      Number(ownField(matched[0], "id")),
    );
  const candidates = await findCandidateRulesets(
    seam,
    slug,
    base,
    repoRulesets,
    definition,
  );
  return candidates.ok
    ? {
        ok: true,
        matchedRulesetId: undefined,
        liveRuleset: undefined,
        candidateRulesets: candidates.candidates,
      }
    : candidates;
}

function checkRunNames(res: SeamResult): readonly string[] | undefined {
  const runs = res.status === 200 ? ownField(res.body, "check_runs") : null;
  return Array.isArray(runs)
    ? runs
        .map((run) => ownField(run, "name"))
        .filter((name): name is string => typeof name === "string")
    : undefined;
}

function recentPullRequestShas(res: SeamResult): readonly string[] | undefined {
  if (res.status !== 200 || !Array.isArray(res.body)) return undefined;
  const shas: string[] = [];
  for (const pull of unknownList(res.body)) {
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
  const addRuns = (res: SeamResult) => {
    const found = checkRunNames(res);
    if (found === undefined) {
      if (!unreadable.includes("check_runs")) unreadable.push("check_runs");
    } else for (const name of found) names.add(name);
  };
  addRuns(branchRuns);
  const pullShas = recentPullRequestShas(pullsResponse);
  if (pullShas === undefined) {
    unreadable.push("pulls");
    return [...names];
  }
  for (const response of await Promise.all(
    pullShas.map((sha) =>
      seam.request("GET", `${base}/commits/${sha}/check-runs`),
    ),
  ))
    addRuns(response);
  return [...names];
}

async function readSecondarySettings(
  seam: SettingsSeam,
  slug: RepositoryTarget,
  base: string,
  defaultBranch: string,
) {
  const get = (path: string) => seam.request("GET", `${base}${path}`);
  const [vulnAlerts, autoFixes, pvr, workflowPerms, forkApproval, retention] =
    await Promise.all([
      get("/vulnerability-alerts"),
      get("/automated-security-fixes"),
      get("/private-vulnerability-reporting"),
      get("/actions/permissions/workflow"),
      get("/actions/permissions/fork-pr-contributor-approval"),
      get("/actions/permissions/artifact-and-log-retention"),
    ]);

  const unreadable: string[] = [];
  const read = <T>(
    response: SeamResult,
    key: string,
    fieldName: string,
    fallback: T,
    check: (value: unknown) => value is T,
  ): T => {
    if (response.status === 200) {
      const value = ownField(response.body, key);
      if (check(value)) return value;
    }
    unreadable.push(fieldName);
    return fallback;
  };
  const readBool = (res: SeamResult, key: string, fieldName: string) =>
    read(
      res,
      key,
      fieldName,
      false,
      (v): v is boolean => typeof v === "boolean",
    );
  const security: LiveRepositoryState["security"] = {
    vulnerability_alerts:
      vulnAlerts.status === 204 || vulnAlerts.status === 200
        ? true
        : vulnAlerts.status === 404
          ? false
          : (unreadable.push("security.vulnerability_alerts"), false),
    automated_security_fixes: readBool(
      autoFixes,
      "enabled",
      "security.automated_security_fixes",
    ),
    private_vulnerability_reporting: readBool(
      pvr,
      "enabled",
      "security.private_vulnerability_reporting",
    ),
  };
  const actions: LiveRepositoryState["actions"] = {
    default_workflow_permissions: read(
      workflowPerms,
      "default_workflow_permissions",
      "actions.default_workflow_permissions",
      "read",
      (v): v is WorkflowPermission => v === "read" || v === "write",
    ),
    can_approve_pull_request_reviews: readBool(
      workflowPerms,
      "can_approve_pull_request_reviews",
      "actions.can_approve_pull_request_reviews",
    ),
    fork_pr_contributor_approval: read(
      forkApproval,
      "approval_policy",
      "actions.fork_pr_contributor_approval",
      "",
      (v): v is string => typeof v === "string" && v.trim() !== "",
    ),
    artifact_and_log_retention_days: read(
      retention,
      "days",
      "actions.artifact_and_log_retention_days",
      0,
      (v): v is number =>
        typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
    ),
  };
  const recentChecks = await readRecentChecks(
    seam,
    base,
    defaultBranch,
    unreadable,
  );
  return unreadable.length > 0
    ? unreadableFieldsRefusal(slug, unreadable)
    : { ok: true as const, security, actions, recentChecks };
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
  if (repoResponse.status !== 200)
    return (
      ghAccessRefusal(slug, repoResponse) ??
      apiFailedRefusal(
        `GET ${base}`,
        repoResponse,
        `check repository access for ${repoLabel(slug)} and rerun bun run repo-settings.`,
      )
    );

  const extracted = readRepositoryFields(repoResponse.body);
  if (!extracted.ok)
    return unreadableFieldsRefusal(slug, extracted.unreadableFields);

  const defaultBranchRaw = ownField(repoResponse.body, "default_branch");
  if (typeof defaultBranchRaw !== "string" || defaultBranchRaw.trim() === "")
    return unreadableFieldsRefusal(slug, ["default_branch"]);

  const adminRaw = ownField(
    ownField(repoResponse.body, "permissions"),
    "admin",
  );
  if (typeof adminRaw !== "boolean")
    return unreadableFieldsRefusal(slug, ["permissions.admin"]);
  const admin = adminRaw;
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
  const repo = repoLabel(slug);
  const forbidden = (label: string, res: SeamResult) =>
    refusal(
      "rule-suites-forbidden",
      `Cannot read ${label} on ${repo} (HTTP 403): ${res.message ?? "forbidden"}.`,
      `ask a repository admin on ${repo} to inspect rule suites or grant read access.`,
    );
  const explainRepair = `check repository access on ${repo} and rerun bun run repo-settings --explain.`;
  if (listResponse.status === 403)
    return forbidden("rule suites", listResponse);
  if (listResponse.status !== 200)
    return (
      ghAccessRefusal(slug, listResponse) ??
      apiFailedRefusal(
        `GET ${base}/rulesets/rule-suites`,
        listResponse,
        explainRepair,
      )
    );

  if (!Array.isArray(listResponse.body))
    return unreadableFieldsRefusal(slug, ["rule_suites"]);
  const failedSuites = Array.from<unknown>(listResponse.body).filter(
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
      return forbidden(`rule suite ${String(id)}`, detailResponse);
    if (detailResponse.status !== 200)
      return apiFailedRefusal(
        `GET ${base}/rulesets/rule-suites/${String(id)}`,
        detailResponse,
        explainRepair,
      );
    const rawEvaluations = ownField(detailResponse.body, "rule_evaluations");
    if (!Array.isArray(rawEvaluations))
      return unreadableFieldsRefusal(slug, [
        `rule_suites.${String(id)}.rule_evaluations`,
      ]);
    const detail = detailResponse.body;
    const textField = (obj: unknown, key: string, fallback = "") =>
      readText(ownField(obj, key), fallback);
    const evaluations = unknownList(rawEvaluations)
      .filter((item) => ownField(item, "result") === "fail")
      .map((item) => ({
        ruleType: textField(item, "rule_type", "unknown"),
        rulesetName: textField(
          ownField(item, "rule_source"),
          "name",
          "unknown",
        ),
        result: textField(item, "result", "fail"),
        enforcement: textField(item, "enforcement", "active"),
      }));
    explanations.push({
      id,
      ref: textField(detail, "ref", textField(suite, "ref")),
      actor: textField(detail, "actor_name", textField(suite, "actor_name")),
      result: textField(detail, "result", "fail"),
      evaluations,
    });
  }

  return { ok: true, slug, suites: explanations };
}
