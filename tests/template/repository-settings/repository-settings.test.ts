import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { repositorySettingsDriftChecks } from "../../../src/repository-settings/repository-settings.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import { type SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import {
  applyRepositorySettings,
  planRepositorySettings,
  readRuleSuites,
  type SettingsRefusal,
} from "../../../src/repository-settings/settings-apply.ts";
import { SETTINGS_DEFINITION_FILE } from "../../../src/repository-settings/settings-definition.ts";
import { workflowChecks } from "../../../src/repository-settings/workflow-checks.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const fixturesDir = join(
  ROOT,
  "tests",
  "template",
  "repository-settings",
  "fixtures",
);
const templateSlug = {
  repositoryOwner: "nathanvale",
  name: "agent-repo-template",
};
const throwawaySlug = { repositoryOwner: "nathanvale", name: "throwaway-repo" };

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
}

function trackingSeam(state: FixtureState): {
  readonly seam: SettingsSeam;
  readonly writes: { method: string; endpoint: string }[];
} {
  const inner = createFixtureSeam(state);
  const writes: { method: string; endpoint: string }[] = [];
  return {
    writes,
    seam: {
      request: async (method, endpoint, payload) => {
        if (method !== "GET") writes.push({ method, endpoint });
        return await inner.request(method, endpoint, payload);
      },
    },
  };
}

test("plan reports no differences on the matching template fixture despite server fields and rule order", async () => {
  const { seam, writes } = trackingSeam(loadFixture("template-settings.json"));
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.differences).toEqual([]);
  expect(planned.plan.warnings).toEqual([]);
  expect(planned.plan.rulesetAction).toBe("none");
  expect(planned.plan.manualChecklist.length).toBeGreaterThanOrEqual(2);
  expect(writes).toEqual([]);
});

test("plan lists every difference on a drifted throwaway repository, apply fixes them, and a second plan and apply report none", async () => {
  const state = loadFixture("settings-drift.json");
  const { seam, writes } = trackingSeam(state);

  const firstPlan = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(firstPlan.ok).toBe(true);
  if (!firstPlan.ok) return;
  expect(firstPlan.plan.rulesetAction).toBe("create");
  expect(firstPlan.plan.differences.map((diff) => diff.field)).toContain(
    "repository.allow_merge_commit",
  );
  expect(firstPlan.plan.differences.map((diff) => diff.field)).toContain(
    "ruleset.main",
  );
  expect(writes).toEqual([]);

  const firstApply = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(firstApply.ok).toBe(true);
  if (!firstApply.ok) return;
  expect(firstApply.applied).toBeGreaterThan(0);
  expect(writes.length).toBeGreaterThan(0);

  const writesAfterFirstApply = writes.length;
  const secondPlan = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(secondPlan.ok).toBe(true);
  if (!secondPlan.ok) return;
  expect(secondPlan.plan.differences).toEqual([]);
  expect(writes.length).toBe(writesAfterFirstApply);

  const secondApply = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(secondApply.ok).toBe(true);
  if (!secondApply.ok) return;
  expect(secondApply.applied).toBe(0);
  expect(writes.length).toBe(writesAfterFirstApply);
});

test("required status checks are derived from ci.yml so a generated repository requires only its own job names", async () => {
  const generatedRoot = folder("generated-ci-");
  cpSync(
    join(ROOT, SETTINGS_DEFINITION_FILE),
    join(generatedRoot, SETTINGS_DEFINITION_FILE),
  );
  mkdirSync(join(generatedRoot, ".github", "workflows"), { recursive: true });
  cpSync(
    join(ROOT, "generated-repository", "hosted-check", "ci.yml"),
    join(generatedRoot, ".github", "workflows", "ci.yml"),
  );

  const templateWorkflow = readFileSync(
    join(ROOT, ".github", "workflows", "ci.yml"),
    "utf8",
  );
  expect(workflowChecks(templateWorkflow)).toEqual([
    "check",
    "fault-replay",
    "test (1)",
    "test (2)",
    "test (3)",
    "upgrade-gate",
  ]);

  const { seam } = trackingSeam(loadFixture("settings-drift.json"));
  const planned = await planRepositorySettings(
    generatedRoot,
    seam,
    throwawaySlug,
  );
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  const checksRule = planned.plan.wantedRuleset.rules.find(
    (rule) => rule.type === "required_status_checks",
  );
  expect(checksRule).toEqual({
    type: "required_status_checks",
    parameters: {
      do_not_enforce_on_create: false,
      strict_required_status_checks_policy: false,
      required_status_checks: [{ context: "check", integration_id: 15368 }],
    },
  });
});

test("doctor drift check warns on planted merge commit drift with Repair, is silent when matching, and never writes", async () => {
  const matching = trackingSeam(loadFixture("template-settings.json"));
  const cleanResults = await repositorySettingsDriftChecks(ROOT, {
    seam: matching.seam,
    slug: templateSlug,
  });
  expect(cleanResults).toEqual([]);
  expect(matching.writes).toEqual([]);

  const driftedState = loadFixture("template-settings.json");
  driftedState.repository["allow_merge_commit"] = true;
  const drifted = trackingSeam(driftedState);
  const warnings = await repositorySettingsDriftChecks(ROOT, {
    seam: drifted.seam,
    slug: templateSlug,
  });
  expect(warnings).toEqual([
    {
      status: "WARN",
      check: "repo-settings:repository.allow_merge_commit",
      detail:
        "GitHub setting drifted: repository.allow_merge_commit: true -> false. Repair: run bun run repo-settings apply.",
    },
  ]);
  expect(drifted.writes).toEqual([]);
});

test("apply without admin rights refuses with a Repair and changes nothing", async () => {
  const { seam, writes } = trackingSeam(loadFixture("apply-refusal.json"));
  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(applied.ok).toBe(false);
  if (applied.ok) return;
  expect(applied.kind).toBe("not-admin");
  expect(applied.repair).toContain("admin");
  expect(writes).toEqual([]);
});

test("apply fails on read-back mismatch when GitHub ignores a write", async () => {
  const state = loadFixture("settings-drift.json");
  state.ignore_writes = true;
  const { seam } = trackingSeam(state);
  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(applied.ok).toBe(false);
  if (applied.ok) return;
  expect(applied.kind).toBe("readback-mismatch");
  expect(applied.remaining?.length).toBeGreaterThan(0);
  expect(applied.repair).toContain("repo-settings --plan");
});

test("plan refuses clearly on a Free private repository naming the plan limit", async () => {
  const { seam } = trackingSeam(loadFixture("plan-limit.json"));
  const planned = await planRepositorySettings(ROOT, seam, {
    repositoryOwner: "nathanvale",
    name: "private-free-repo",
  });
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("plan-limit");
  expect(planned.message).toContain("GitHub Free");
  expect(planned.repair).toContain("GitHub Pro");
});

test("plan refuses duplicate rulesets by name and prints their ids", async () => {
  const state = loadFixture("template-settings.json");
  const first = state.rulesets?.[0];
  if (first !== undefined) {
    state.rulesets = [first, { ...first, id: 27489699 }];
  }
  const { seam } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("duplicate-ruleset");
  expect(planned.message).toContain("27489633");
  expect(planned.message).toContain("27489699");
});

test("plan warns on a required check that has not run recently", async () => {
  const state = loadFixture("template-settings.json");
  state.check_runs = { check_runs: [{ name: "check" }] };
  const { seam } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("none");
  expect(
    planned.plan.warnings.some((line) => line.includes('"upgrade-gate"')),
  ).toBe(true);
});

function driftedStateWithRuleset(
  overrides: Record<string, unknown>,
): FixtureState {
  const state = loadFixture("settings-drift.json");
  const [templateRuleset] =
    loadFixture("template-settings.json").rulesets ?? [];
  if (templateRuleset === undefined)
    throw new Error("template-settings.json fixture has no ruleset");
  state.rulesets = [{ ...templateRuleset, ...overrides }];
  return state;
}

test("plan and apply refuse a candidate ruleset under another name, naming it, and write nothing", async () => {
  const state = driftedStateWithRuleset({ id: 28216365, name: "main branch" });
  const { seam, writes } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);

  const expected: SettingsRefusal = {
    ok: false,
    kind: "candidate-ruleset",
    message:
      'No ruleset named "main" on nathanvale/throwaway-repo, but ruleset "main branch" (id 28216365) has the same target and conditions; repo-settings will not adopt it or create a second ruleset beside it.',
    repair:
      'rename ruleset "main branch" (id 28216365) to "main" so the next run updates it, or delete it, then rerun bun run repo-settings.',
  };
  expect(planned).toEqual(expected);
  expect(applied).toEqual(expected);
  expect(writes).toEqual([]);
});

test("a candidate ruleset renamed to the wanted name is updated in place, not created beside", async () => {
  const state = driftedStateWithRuleset({
    id: 28216365,
    name: "main",
    enforcement: "evaluate",
  });
  const { seam, writes } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("update");
  expect(planned.plan.matchedRulesetId).toBe(28216365);

  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(applied.ok).toBe(true);
  const rulesetWrites = writes.filter((write) =>
    write.endpoint.includes("/rulesets"),
  );
  expect(rulesetWrites).toEqual([
    {
      method: "PUT",
      endpoint: "/repos/nathanvale/throwaway-repo/rulesets/28216365",
    },
  ]);
  expect(state.rulesets?.map((ruleset) => ruleset["id"])).toEqual([28216365]);
});

test("a ruleset under another name with other conditions is no candidate, so the wanted ruleset is still created", async () => {
  const state = driftedStateWithRuleset({
    id: 28216365,
    name: "release branches",
    conditions: {
      ref_name: { include: ["refs/heads/release/*"], exclude: [] },
    },
  });
  const { seam, writes } = trackingSeam(state);

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("create");

  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(applied.ok).toBe(true);
  expect(
    writes.filter((write) => write.endpoint.includes("/rulesets")),
  ).toEqual([
    { method: "POST", endpoint: "/repos/nathanvale/throwaway-repo/rulesets" },
  ]);
});

test("plan refuses when repository merge fields are unreadable rather than reporting a diff", async () => {
  const state = loadFixture("template-settings.json");
  delete state.repository["allow_squash_merge"];
  const { seam } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("unreadable-field");
  expect(planned.message).toContain("allow_squash_merge");
});

test("plan refuses when repository merge methods disagree with ruleset allowed_merge_methods", async () => {
  const tempRoot = folder("merge-conflict-");
  const definition: Record<string, unknown> = JSON.parse(
    readFileSync(join(ROOT, SETTINGS_DEFINITION_FILE), "utf8"),
  ) as Record<string, unknown>;
  const repo = definition["repository"] as Record<string, unknown>;
  repo["allow_merge_commit"] = true;
  writeFileSync(
    join(tempRoot, SETTINGS_DEFINITION_FILE),
    JSON.stringify(definition, null, 2),
  );
  mkdirSync(join(tempRoot, ".github", "workflows"), { recursive: true });
  cpSync(
    join(ROOT, ".github", "workflows", "ci.yml"),
    join(tempRoot, ".github", "workflows", "ci.yml"),
  );
  const { seam } = trackingSeam(loadFixture("template-settings.json"));
  const planned = await planRepositorySettings(tempRoot, seam, templateSlug);
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("merge-method-conflict");
});

test("explain prints the matching failed rule suite reason and refuses cleanly on 403", async () => {
  const { seam } = trackingSeam(loadFixture("failed-rule-suite.json"));
  const explained = await readRuleSuites(seam, templateSlug);
  expect(explained.ok).toBe(true);
  if (!explained.ok) return;
  expect(explained.suites).toEqual([
    {
      id: 7701,
      ref: "refs/heads/main",
      actor: "agent-worker",
      result: "fail",
      evaluations: [
        {
          ruleType: "non_fast_forward",
          rulesetName: "main",
          result: "fail",
          enforcement: "active",
        },
      ],
    },
  ]);

  const forbiddenState = loadFixture("failed-rule-suite.json");
  forbiddenState.rule_suites_status = 403;
  const forbidden = await readRuleSuites(
    createFixtureSeam(forbiddenState),
    templateSlug,
  );
  expect(forbidden.ok).toBe(false);
  if (forbidden.ok) return;
  expect(forbidden.kind).toBe("rule-suites-forbidden");
});

test("plan refuses unreadable secondary endpoints with unreadable-field naming the field and apply makes no writes", async () => {
  const state = loadFixture("template-settings.json");
  state.endpoint_errors = {
    "/automated-security-fixes": { status: 403, message: "Forbidden" },
  };
  const { seam, writes } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("unreadable-field");
  expect(planned.message).toContain("security.automated_security_fixes");

  const applied = await applyRepositorySettings(ROOT, seam, templateSlug);
  expect(applied.ok).toBe(false);
  expect(writes).toEqual([]);
});

test("plan refuses missing security_and_analysis status instead of collapsing to disabled", async () => {
  const state = loadFixture("template-settings.json");
  delete state.repository["security_and_analysis"];
  const { seam } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("unreadable-field");
  expect(planned.message).toContain(
    "security_and_analysis.secret_scanning.status",
  );
  expect(planned.message).toContain(
    "security_and_analysis.secret_scanning_push_protection.status",
  );
});

test("plan removes the dropped commits job from a ruleset fixture that still requires it", async () => {
  const state = loadFixture("template-settings.json");
  const ruleset = state.rulesets?.[0];
  const rules = Array.isArray(ruleset?.["rules"])
    ? (ruleset["rules"] as Record<string, unknown>[])
    : [];
  const checksRule = rules.find(
    (rule) => rule["type"] === "required_status_checks",
  );
  const params = checksRule?.["parameters"] as
    | { required_status_checks?: { context: string; integration_id: number }[] }
    | undefined;
  params?.required_status_checks?.push({
    context: "commits",
    integration_id: 15368,
  });

  const { seam, writes } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("update");
  expect(planned.plan.differences.map((diff) => diff.field)).toContain(
    "ruleset.rules.required_status_checks",
  );
  const wantedChecks = planned.plan.wantedRuleset.rules.find(
    (rule) => rule.type === "required_status_checks",
  );
  expect(wantedChecks?.type).toBe("required_status_checks");
  if (wantedChecks?.type === "required_status_checks") {
    expect(
      wantedChecks.parameters.required_status_checks.map((c) => c.context),
    ).not.toContain("commits");
  }
  expect(writes).toEqual([]);
});

test("in a generated repository layout, plan sets squash as the only merge method", async () => {
  const generatedRoot = folder("generated-squash-");
  cpSync(
    join(ROOT, SETTINGS_DEFINITION_FILE),
    join(generatedRoot, SETTINGS_DEFINITION_FILE),
  );
  mkdirSync(join(generatedRoot, ".github", "workflows"), { recursive: true });
  cpSync(
    join(ROOT, "generated-repository", "hosted-check", "ci.yml"),
    join(generatedRoot, ".github", "workflows", "ci.yml"),
  );

  const { seam, writes } = trackingSeam(loadFixture("settings-drift.json"));
  const planned = await planRepositorySettings(
    generatedRoot,
    seam,
    throwawaySlug,
  );
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.definition.repository.allow_squash_merge).toBe(true);
  expect(planned.definition.repository.allow_merge_commit).toBe(false);
  expect(planned.definition.repository.allow_rebase_merge).toBe(false);
  expect(planned.definition.repository.squash_merge_commit_title).toBe(
    "PR_TITLE",
  );
  expect(planned.definition.repository.squash_merge_commit_message).toBe(
    "PR_BODY",
  );
  const prRule = planned.plan.wantedRuleset.rules.find(
    (rule) => rule.type === "pull_request",
  );
  expect(prRule?.type).toBe("pull_request");
  if (prRule?.type === "pull_request") {
    expect(prRule.parameters.allowed_merge_methods).toEqual(["squash"]);
  }
  expect(writes).toEqual([]);
});
