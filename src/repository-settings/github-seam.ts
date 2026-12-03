import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readText } from "./settings-definition.ts";

export type SeamAction = "GET" | "PATCH" | "POST" | "PUT" | "DELETE";

export type SeamResult = {
  readonly status: number;
  readonly body: unknown;
  readonly message?: string;
};

export type SettingsSeam = {
  readonly request: (
    method: SeamAction,
    endpoint: string,
    payload?: unknown,
  ) => Promise<SeamResult>;
};

export type RepositoryTarget = {
  readonly repositoryOwner: string;
  readonly name: string;
};

const ghTimeoutMilliseconds = 15_000;
const gitTimeoutMilliseconds = 4_000;
const gitLocationVariables: readonly string[] = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
];

function sanitizedGitEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const cleaned = Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !gitLocationVariables.includes(name),
    ),
  );
  return {
    ...cleaned,
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
}

function runGitOriginUrl(
  root: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): RepositoryTarget | undefined {
  const remote = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: sanitizedGitEnvironment(env),
    stdout: "pipe",
    stderr: "pipe",
    timeout: gitTimeoutMilliseconds,
  });
  if (remote.exitCode !== 0) return undefined;
  return parseRemoteTarget(remote.stdout.toString());
}

export function originRepositoryTarget(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): RepositoryTarget | undefined {
  return runGitOriginUrl(root, ["remote", "get-url", "--push", "origin"], env);
}

function parseRemoteTarget(url: string): RepositoryTarget | undefined {
  const trimmed = url.trim().replace(/\.git$/, "");
  const httpsMatch = /^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)$/i.exec(
    trimmed,
  );
  if (httpsMatch?.[1] !== undefined && httpsMatch[2] !== undefined)
    return { repositoryOwner: httpsMatch[1], name: httpsMatch[2] };
  const sshMatch =
    /^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s]+)$/i.exec(trimmed);
  if (sshMatch?.[1] !== undefined && sshMatch[2] !== undefined)
    return { repositoryOwner: sshMatch[1], name: sshMatch[2] };
  return undefined;
}

function parseRepositorySlug(value: string): RepositoryTarget | undefined {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(value.trim());
  if (match?.[1] === undefined || match[2] === undefined) return undefined;
  return { repositoryOwner: match[1], name: match[2] };
}

export function resolveRepositoryTarget(
  root: string,
  explicitRepo?: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): RepositoryTarget | undefined {
  if (explicitRepo !== undefined) return parseRepositorySlug(explicitRepo);
  const pushTarget = originRepositoryTarget(root, env);
  if (pushTarget !== undefined) return pushTarget;
  const fetchTarget = runGitOriginUrl(
    root,
    ["remote", "get-url", "origin"],
    env,
  );
  if (fetchTarget !== undefined) return fetchTarget;
  const repositoryJson = join(root, "repository.json");
  if (!existsSync(repositoryJson)) return undefined;
  try {
    const data: unknown = JSON.parse(readFileSync(repositoryJson, "utf8"));
    const web: unknown =
      typeof data === "object" && data !== null
        ? Reflect.get(data, "web")
        : undefined;
    return typeof web === "string" ? parseRemoteTarget(web) : undefined;
  } catch {
    return undefined;
  }
}

function parseJsonBody(
  text: string,
):
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly raw: string } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, body: null };
  try {
    return { ok: true, body: JSON.parse(trimmed) };
  } catch {
    return { ok: false, raw: trimmed };
  }
}

function extractHttpStatus(stderr: string, body: unknown): number {
  const bodyStatus: unknown =
    typeof body === "object" && body !== null
      ? Reflect.get(body, "status")
      : undefined;
  if (typeof bodyStatus === "string" && /^\d{3}$/.test(bodyStatus))
    return Number(bodyStatus);
  if (typeof bodyStatus === "number") return bodyStatus;
  const match = /HTTP (\d{3})/.exec(stderr);
  return match?.[1] !== undefined ? Number(match[1]) : 0;
}

function extractMessage(stderr: string, body: unknown): string {
  const bodyMessage: unknown =
    typeof body === "object" && body !== null
      ? Reflect.get(body, "message")
      : undefined;
  if (typeof bodyMessage === "string" && bodyMessage.trim() !== "")
    return bodyMessage.trim();
  return stderr.trim();
}

export function commandSeamArguments(
  method: SeamAction,
  endpoint: string,
  hasPayload: boolean,
): readonly string[] {
  const args = [
    "gh",
    "api",
    "--hostname",
    "github.com",
    "--method",
    method,
    "-H",
    "Accept: application/vnd.github+json",
    "-H",
    "X-GitHub-Api-Version: 2022-11-28",
    endpoint,
  ];
  if (hasPayload) args.push("--input", "-");
  return args;
}

export function commandSeam(
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SettingsSeam {
  return {
    request: async (method, endpoint, payload) => {
      const args = [
        ...commandSeamArguments(method, endpoint, payload !== undefined),
      ];
      const result = Bun.spawnSync(args, {
        cwd,
        env,
        stdin:
          payload === undefined
            ? "ignore"
            : new TextEncoder().encode(JSON.stringify(payload)),
        stdout: "pipe",
        stderr: "pipe",
        timeout: ghTimeoutMilliseconds,
      });
      await Promise.resolve();
      if (result.exitedDueToTimeout)
        return {
          status: 0,
          body: null,
          message: `gh api ${method} ${endpoint} timed out after ${String(ghTimeoutMilliseconds)} ms`,
        };
      const stdout = result.stdout.toString();
      const stderr = result.stderr.toString();
      const parsed = parseJsonBody(stdout);
      if (result.exitCode === 0) {
        if (!parsed.ok)
          return {
            status: 0,
            body: null,
            message: `gh api ${method} ${endpoint} returned invalid JSON`,
          };
        return { status: 200, body: parsed.body };
      }
      const body = parsed.ok ? parsed.body : parsed.raw;
      return {
        status: extractHttpStatus(stderr, body),
        body,
        message: extractMessage(stderr, body),
      };
    },
  };
}

export type FixtureState = {
  repository: Record<string, unknown>;
  rulesets?: Record<string, unknown>[];
  rulesets_status?: number;
  rulesets_message?: string;
  vulnerability_alerts?: { enabled: boolean };
  automated_security_fixes?: { enabled: boolean };
  private_vulnerability_reporting?: { enabled: boolean };
  workflow_permissions?: {
    default_workflow_permissions: string;
    can_approve_pull_request_reviews: boolean;
  };
  fork_pr_contributor_approval?: { approval_policy: string };
  artifact_and_log_retention?: { days: number };
  check_runs?: { check_runs: { name: string }[] };
  pulls?: { head: { sha: string } }[];
  commit_check_runs?: Record<string, { check_runs: { name: string }[] }>;
  endpoint_errors?: Record<
    string,
    { status: number; message?: string | undefined }
  >;
  rule_suites?: Record<string, unknown>[];
  rule_suite_details?: Record<string, Record<string, unknown>>;
  rule_suites_status?: number;
  rule_suites_message?: string;
  ignore_writes?: boolean;
};

function mergeSecurityAnalysis(
  existing: unknown,
  incoming: unknown,
): Record<string, unknown> {
  const current =
    typeof existing === "object" &&
    existing !== null &&
    !Array.isArray(existing)
      ? Object.fromEntries(Object.entries(existing))
      : {};
  const next =
    typeof incoming === "object" &&
    incoming !== null &&
    !Array.isArray(incoming)
      ? Object.fromEntries(Object.entries(incoming))
      : {};
  return { ...current, ...next };
}

function cloneResult(body: unknown, status = 200): SeamResult {
  return { status, body: structuredClone(body) };
}

function applyFixtureWrite(
  state: FixtureState,
  onMutate: (() => void) | undefined,
  write: () => void,
): void {
  if (state.ignore_writes === true) return;
  write();
  onMutate?.();
}

function handleRepositoryEndpoint(
  state: FixtureState,
  method: SeamAction,
  bodyObj: Record<string, unknown>,
  onMutate?: () => void,
): SeamResult | undefined {
  if (method === "GET") return cloneResult(state.repository);
  if (method !== "PATCH") return undefined;
  applyFixtureWrite(state, onMutate, () => {
    for (const [key, value] of Object.entries(bodyObj)) {
      state.repository[key] =
        key === "security_and_analysis"
          ? mergeSecurityAnalysis(state.repository[key], value)
          : value;
    }
  });
  return cloneResult(state.repository);
}

function handleVulnerabilityAlertsEndpoint(
  state: FixtureState,
  method: SeamAction,
  onMutate?: () => void,
): SeamResult | undefined {
  if (method === "GET") {
    return state.vulnerability_alerts?.enabled === true
      ? { status: 204, body: null }
      : fixtureError(
          404,
          "Vulnerability alerts are disabled for this repository.",
        );
  }
  if (method !== "PUT" && method !== "DELETE") return undefined;
  applyFixtureWrite(state, onMutate, () => {
    state.vulnerability_alerts = { enabled: method === "PUT" };
  });
  return { status: 204, body: null };
}

function handleToggleEndpoint(
  state: FixtureState,
  key: "automated_security_fixes" | "private_vulnerability_reporting",
  method: SeamAction,
  onMutate?: () => void,
): SeamResult | undefined {
  if (method === "GET") return cloneResult(state[key] ?? { enabled: false });
  if (method !== "PUT" && method !== "DELETE") return undefined;
  if (
    state.ignore_writes !== true &&
    key === "automated_security_fixes" &&
    method === "PUT" &&
    state.vulnerability_alerts?.enabled !== true
  ) {
    return fixtureError(
      422,
      "Vulnerability alerts must be enabled to configure automated security fixes.",
    );
  }
  applyFixtureWrite(state, onMutate, () => {
    state[key] = { enabled: method === "PUT" };
  });
  return { status: 204, body: null };
}

function handleGetPutEndpoint(
  state: FixtureState,
  method: SeamAction,
  current: unknown,
  write: () => void,
  onMutate?: () => void,
): SeamResult | undefined {
  if (method === "GET") return cloneResult(current);
  if (method !== "PUT") return undefined;
  applyFixtureWrite(state, onMutate, write);
  return { status: 204, body: null };
}

function handleActionsEndpoint(
  state: FixtureState,
  clean: string,
  method: SeamAction,
  bodyObj: Record<string, unknown>,
  onMutate?: () => void,
): SeamResult | undefined {
  if (clean.endsWith("/actions/permissions/workflow"))
    return handleGetPutEndpoint(
      state,
      method,
      state.workflow_permissions ?? {
        default_workflow_permissions: "read",
        can_approve_pull_request_reviews: false,
      },
      () => {
        state.workflow_permissions = {
          default_workflow_permissions: readText(
            bodyObj["default_workflow_permissions"],
            "read",
          ),
          can_approve_pull_request_reviews: Boolean(
            bodyObj["can_approve_pull_request_reviews"],
          ),
        };
      },
      onMutate,
    );
  if (clean.endsWith("/actions/permissions/fork-pr-contributor-approval"))
    return handleGetPutEndpoint(
      state,
      method,
      state.fork_pr_contributor_approval ?? {
        approval_policy: "first_time_contributors",
      },
      () => {
        state.fork_pr_contributor_approval = {
          approval_policy: readText(
            bodyObj["approval_policy"],
            "all_external_contributors",
          ),
        };
      },
      onMutate,
    );
  if (clean.endsWith("/actions/permissions/artifact-and-log-retention"))
    return handleGetPutEndpoint(
      state,
      method,
      state.artifact_and_log_retention ?? { days: 90 },
      () => {
        state.artifact_and_log_retention = {
          days: Number(bodyObj["days"] ?? 30),
        };
      },
      onMutate,
    );
  return undefined;
}

function fixtureError(status: number, message: string): SeamResult {
  return { status, body: { message }, message };
}

function handleRuleSuitesList(state: FixtureState): SeamResult {
  const failedStatus = state.rule_suites_status;
  if (failedStatus !== undefined && failedStatus >= 400)
    return fixtureError(failedStatus, state.rule_suites_message ?? "Forbidden");
  return { status: 200, body: structuredClone(state.rule_suites ?? []) };
}

function handleRuleSuitesEndpoint(
  state: FixtureState,
  clean: string,
  method: SeamAction,
): SeamResult | undefined {
  if (clean.endsWith("/rulesets/rule-suites"))
    return handleRuleSuitesList(state);
  const suiteId = /\/rulesets\/rule-suites\/(\d+)$/.exec(clean)?.[1];
  if (suiteId === undefined || method !== "GET") return undefined;
  const detail = state.rule_suite_details?.[suiteId];
  return detail === undefined
    ? fixtureError(404, "Not Found")
    : { status: 200, body: structuredClone(detail) };
}

function listRulesetSummaries(state: FixtureState, query: string): SeamResult {
  const summaries = (state.rulesets ?? []).map((ruleset) => ({
    id: ruleset["id"],
    name: ruleset["name"],
    target: ruleset["target"],
    source_type: ruleset["source_type"] ?? "Repository",
    enforcement: ruleset["enforcement"],
  }));
  const params = new URLSearchParams(query);
  const perPageRaw = Number(params.get("per_page"));
  const pageRaw = Number(params.get("page"));
  if (
    Number.isSafeInteger(perPageRaw) &&
    perPageRaw > 0 &&
    Number.isSafeInteger(pageRaw) &&
    pageRaw > 0
  ) {
    const start = (pageRaw - 1) * perPageRaw;
    return { status: 200, body: summaries.slice(start, start + perPageRaw) };
  }
  return { status: 200, body: summaries };
}

function handleRulesetsCollection(
  state: FixtureState,
  method: SeamAction,
  query: string,
  bodyObj: Record<string, unknown>,
  allocateId: () => number,
  onMutate?: () => void,
): SeamResult | undefined {
  const failedStatus = state.rulesets_status;
  if (failedStatus !== undefined && failedStatus >= 400)
    return fixtureError(failedStatus, state.rulesets_message ?? "Forbidden");
  if (method === "GET") return listRulesetSummaries(state, query);
  if (method !== "POST") return undefined;
  const created = { id: allocateId(), source_type: "Repository", ...bodyObj };
  applyFixtureWrite(state, onMutate, () => {
    state.rulesets = [...(state.rulesets ?? []), created];
  });
  return cloneResult(created, 201);
}

function handleRulesetItem(
  state: FixtureState,
  targetId: number,
  method: SeamAction,
  bodyObj: Record<string, unknown>,
  onMutate?: () => void,
): SeamResult | undefined {
  const list = state.rulesets ?? [];
  const index = list.findIndex((item) => Number(item["id"]) === targetId);
  if (index < 0) return fixtureError(404, "Not Found");
  if (method === "GET") return cloneResult(list[index]);
  if (method !== "PUT") return undefined;
  const updated = { id: targetId, source_type: "Repository", ...bodyObj };
  applyFixtureWrite(state, onMutate, () => {
    list[index] = updated;
  });
  return cloneResult(updated);
}

function matchEndpointError(
  state: FixtureState,
  clean: string,
): SeamResult | undefined {
  if (state.endpoint_errors === undefined) return undefined;
  for (const [pattern, failure] of Object.entries(state.endpoint_errors)) {
    if (clean === pattern || clean.endsWith(pattern)) {
      return fixtureError(
        failure.status,
        failure.message ?? `HTTP ${String(failure.status)}`,
      );
    }
  }
  return undefined;
}

function handleCheckRunsEndpoint(
  state: FixtureState,
  clean: string,
): SeamResult {
  const ref = /\/commits\/([^/]+)\/check-runs$/.exec(clean)?.[1];
  if (
    ref !== undefined &&
    state.commit_check_runs !== undefined &&
    Object.hasOwn(state.commit_check_runs, ref)
  ) {
    return cloneResult(state.commit_check_runs[ref]);
  }
  const defaultBranch = readText(state.repository["default_branch"], "main");
  if (ref === defaultBranch || state.commit_check_runs === undefined) {
    return cloneResult(state.check_runs ?? { check_runs: [] });
  }
  return { status: 200, body: { check_runs: [] } };
}

function dispatchFixtureRequest(
  state: FixtureState,
  method: SeamAction,
  clean: string,
  query: string,
  bodyObj: Record<string, unknown>,
  allocateId: () => number,
  onMutate?: () => void,
): SeamResult | undefined {
  const forcedError = matchEndpointError(state, clean);
  if (forcedError !== undefined) return forcedError;
  const routes: readonly (readonly [boolean, () => SeamResult | undefined])[] =
    [
      [
        /^\/repos\/[^/]+\/[^/]+$/.test(clean),
        () => handleRepositoryEndpoint(state, method, bodyObj, onMutate),
      ],
      [
        clean.endsWith("/vulnerability-alerts"),
        () => handleVulnerabilityAlertsEndpoint(state, method, onMutate),
      ],
      [
        clean.endsWith("/automated-security-fixes"),
        () =>
          handleToggleEndpoint(
            state,
            "automated_security_fixes",
            method,
            onMutate,
          ),
      ],
      [
        clean.endsWith("/private-vulnerability-reporting"),
        () =>
          handleToggleEndpoint(
            state,
            "private_vulnerability_reporting",
            method,
            onMutate,
          ),
      ],
      [
        clean.includes("/actions/permissions/"),
        () => handleActionsEndpoint(state, clean, method, bodyObj, onMutate),
      ],
      [
        clean.endsWith("/pulls") && method === "GET",
        () => ({
          status: 200,
          body: structuredClone(state.pulls ?? []),
        }),
      ],
      [
        /\/commits\/[^/]+\/check-runs$/.test(clean) && method === "GET",
        () => handleCheckRunsEndpoint(state, clean),
      ],
      [
        clean.includes("/rulesets/rule-suites"),
        () => handleRuleSuitesEndpoint(state, clean, method),
      ],
      [
        clean.endsWith("/rulesets"),
        () =>
          handleRulesetsCollection(
            state,
            method,
            query,
            bodyObj,
            allocateId,
            onMutate,
          ),
      ],
    ];
  for (const [matched, run] of routes) {
    if (matched) return run();
  }
  const rulesetId = /\/rulesets\/(\d+)$/.exec(clean)?.[1];
  return rulesetId === undefined
    ? undefined
    : handleRulesetItem(state, Number(rulesetId), method, bodyObj, onMutate);
}

export function createFixtureSeam(
  state: FixtureState,
  onMutate?: () => void,
): SettingsSeam {
  let nextRulesetId = 90_000;
  const allocateId = () => {
    nextRulesetId += 1;
    return nextRulesetId;
  };
  return {
    request: async (method, endpoint, payload) => {
      await Promise.resolve();
      const [clean = endpoint, query = ""] = endpoint.split("?");
      const bodyObj: Record<string, unknown> =
        typeof payload === "object" &&
        payload !== null &&
        !Array.isArray(payload)
          ? Object.fromEntries(Object.entries(payload))
          : {};
      return (
        dispatchFixtureRequest(
          state,
          method,
          clean,
          query,
          bodyObj,
          allocateId,
          onMutate,
        ) ?? {
          status: 404,
          body: {
            message: `Unhandled fixture endpoint: ${method} ${endpoint}`,
          },
          message: `Unhandled fixture endpoint: ${method} ${endpoint}`,
        }
      );
    },
  };
}

export function fileFixtureSeam(filePath: string): SettingsSeam {
  // SAFETY: JSON fixture file follows the FixtureState schema verified by tests.
  const state = JSON.parse(readFileSync(filePath, "utf8")) as FixtureState;
  return createFixtureSeam(state, () => {
    writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`);
  });
}
