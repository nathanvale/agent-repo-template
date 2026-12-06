import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import { checkLiveRuleset } from "../../../src/repository-settings/ruleset-record.ts";
import { planRepositorySettings } from "../../../src/repository-settings/settings-apply.ts";
import { readSettingsDefinition } from "../../../src/repository-settings/settings-definition.ts";
import {
  readLiveSettings,
  readRuleSuites,
} from "../../../src/repository-settings/settings-read.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";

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
const templateDefinition = readSettingsDefinition(ROOT);

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
}

function rulesArrayOf(state: FixtureState): Record<string, unknown>[] {
  const ruleset = state.rulesets?.[0];
  if (ruleset === undefined || !Array.isArray(ruleset["rules"])) {
    throw new Error("Expected ruleset with rules array in fixture");
  }
  return ruleset["rules"] as Record<string, unknown>[];
}

test("readLiveSettings refuses missing or non-boolean private instead of reading public", async () => {
  const missing = loadFixture("template-settings.json");
  delete missing.repository["private"];
  const missingResult = await readLiveSettings(
    createFixtureSeam(missing),
    templateSlug,
    templateDefinition,
  );
  expect(missingResult.ok).toBe(false);
  if (missingResult.ok) return;
  expect(missingResult.kind).toBe("unreadable-field");
  expect(missingResult.message).toContain("private");
  expect(missingResult.repair.length).toBeGreaterThan(0);

  const nonBoolean = loadFixture("template-settings.json");
  nonBoolean.repository["private"] = "false";
  const nonBooleanResult = await readLiveSettings(
    createFixtureSeam(nonBoolean),
    templateSlug,
    templateDefinition,
  );
  expect(nonBooleanResult.ok).toBe(false);
  if (nonBooleanResult.ok) return;
  expect(nonBooleanResult.kind).toBe("unreadable-field");
  expect(nonBooleanResult.message).toContain("private");
  expect(nonBooleanResult.repair.length).toBeGreaterThan(0);
});

test("readRuleSuites refuses a failed rule suite without a valid positive integer id instead of querying suite 0", async () => {
  const state = loadFixture("failed-rule-suite.json");
  state.rule_suites = [
    {
      result: "fail",
      ref: "refs/heads/main",
      actor_name: "agent-worker",
    },
  ];
  state.rule_suite_details = {
    "0": {
      id: 0,
      result: "fail",
      ref: "refs/heads/main",
      actor_name: "agent-worker",
      rule_evaluations: [
        {
          rule_type: "non_fast_forward",
          result: "fail",
          enforcement: "active",
          rule_source: { name: "main" },
        },
      ],
    },
  };
  const requested: string[] = [];
  const inner = createFixtureSeam(state);
  const explained = await readRuleSuites(
    {
      request: async (method, endpoint, payload) => {
        requested.push(endpoint);
        return await inner.request(method, endpoint, payload);
      },
    },
    templateSlug,
  );
  expect(explained.ok).toBe(false);
  if (explained.ok) return;
  expect(explained.kind).toBe("unreadable-field");
  expect(explained.message).toContain("rule_suites.id");
  expect(explained.repair.length).toBeGreaterThan(0);
  expect(requested.some((endpoint) => endpoint.endsWith("/0"))).toBe(false);
});

test("readLiveSettings refuses malformed pull request entries instead of treating them as an empty commit list", async () => {
  const state = loadFixture("template-settings.json");
  Reflect.set(state, "pulls", [{ head: {} }]);
  const result = await readLiveSettings(
    createFixtureSeam(state),
    templateSlug,
    templateDefinition,
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.kind).toBe("unreadable-field");
  expect(result.message).toContain("pulls.head.sha");
  expect(result.repair.length).toBeGreaterThan(0);

  const emptyPulls = loadFixture("template-settings.json");
  emptyPulls.pulls = [];
  const emptyResult = await readLiveSettings(
    createFixtureSeam(emptyPulls),
    templateSlug,
    templateDefinition,
  );
  expect(emptyResult.ok).toBe(true);
});

test("readLiveSettings refuses malformed required_status_checks entries one by one", async () => {
  const badContext = loadFixture("template-settings.json");
  const checksRule = rulesArrayOf(badContext).find(
    (rule) => rule["type"] === "required_status_checks",
  );
  const params = checksRule?.["parameters"] as Record<string, unknown>;
  params["required_status_checks"] = [
    { context: "check", integration_id: 15368 },
    { context: "", integration_id: 15368 },
  ];
  const badContextResult = await readLiveSettings(
    createFixtureSeam(badContext),
    templateSlug,
    templateDefinition,
  );
  expect(badContextResult.ok).toBe(false);
  if (badContextResult.ok) return;
  expect(badContextResult.kind).toBe("unreadable-field");
  expect(badContextResult.message).toContain("required_status_checks");
  expect(badContextResult.message).toContain("context");
  expect(badContextResult.repair.length).toBeGreaterThan(0);

  const badIntegration = loadFixture("template-settings.json");
  const checksRule2 = rulesArrayOf(badIntegration).find(
    (rule) => rule["type"] === "required_status_checks",
  );
  const params2 = checksRule2?.["parameters"] as Record<string, unknown>;
  params2["required_status_checks"] = [
    { context: "check", integration_id: "15368" },
  ];
  const badIntegrationResult = await readLiveSettings(
    createFixtureSeam(badIntegration),
    templateSlug,
    templateDefinition,
  );
  expect(badIntegrationResult.ok).toBe(false);
  if (badIntegrationResult.ok) return;
  expect(badIntegrationResult.kind).toBe("unreadable-field");
  expect(badIntegrationResult.message).toContain("required_status_checks");
  expect(badIntegrationResult.message).toContain("integration_id");
  expect(badIntegrationResult.repair.length).toBeGreaterThan(0);

  const nullIntegration = loadFixture("template-settings.json");
  const checksRule3 = rulesArrayOf(nullIntegration).find(
    (rule) => rule["type"] === "required_status_checks",
  );
  const params3 = checksRule3?.["parameters"] as Record<string, unknown>;
  params3["required_status_checks"] = [
    { context: "check", integration_id: null },
    { context: "upgrade-gate" },
  ];
  expect(checkLiveRuleset(nullIntegration.rulesets?.[0])).toEqual([]);
});

test("plan keeps unknown ruleset rule records and adds a plan line naming the rule apply would remove", async () => {
  const state = loadFixture("template-settings.json");
  rulesArrayOf(state).push({ type: "required_signatures" });
  const planned = await planRepositorySettings(
    ROOT,
    createFixtureSeam(state),
    templateSlug,
  );
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("update");
  expect(planned.plan.differences).toContainEqual({
    area: "ruleset",
    field: "ruleset.rules.required_signatures",
    current: { type: "required_signatures" },
    wanted: null,
  });
  expect(
    planned.plan.warnings.some(
      (line) =>
        line.includes("required_signatures") &&
        line.toLowerCase().includes("remove"),
    ),
  ).toBe(true);

  const missingType = loadFixture("template-settings.json");
  rulesArrayOf(missingType).push({ parameters: {} });
  const missingTypeResult = await readLiveSettings(
    createFixtureSeam(missingType),
    templateSlug,
    templateDefinition,
  );
  expect(missingTypeResult.ok).toBe(false);
  if (missingTypeResult.ok) return;
  expect(missingTypeResult.kind).toBe("unreadable-field");
  expect(missingTypeResult.message).toContain("ruleset.rules.type");
  expect(missingTypeResult.repair.length).toBeGreaterThan(0);
});

function expectUnreadable(
  result: {
    readonly ok: boolean;
    readonly kind?: string;
    readonly message?: string;
    readonly repair?: string;
  },
  field: string,
): void {
  expect(result.ok).toBe(false);
  expect(result.kind).toBe("unreadable-field");
  expect(result.message).toContain(field);
  expect((result.repair ?? "").length).toBeGreaterThan(0);
}

test("generated malformed private and rule suite ids always refuse with unreadable-field", async () => {
  const nonBooleans: readonly unknown[] = [
    undefined,
    null,
    0,
    1,
    "true",
    "false",
    "",
    {},
    [],
  ];
  for (const value of nonBooleans) {
    const state = loadFixture("template-settings.json");
    if (value === undefined) delete state.repository["private"];
    else state.repository["private"] = value;
    const result = await readLiveSettings(
      createFixtureSeam(state),
      templateSlug,
      templateDefinition,
    );
    expectUnreadable(result, "private");
  }

  const invalidSuiteIds: readonly unknown[] = [
    undefined,
    null,
    0,
    -1,
    1.5,
    "7701",
    true,
    {},
  ];
  for (const badId of invalidSuiteIds) {
    const state = loadFixture("failed-rule-suite.json");
    const entry: Record<string, unknown> = {
      result: "fail",
      ref: "refs/heads/main",
      actor_name: "agent-worker",
    };
    if (badId !== undefined) entry["id"] = badId;
    state.rule_suites = [entry];
    const result = await readRuleSuites(createFixtureSeam(state), templateSlug);
    expectUnreadable(result, "rule_suites.id");
  }
});

test("generated malformed pulls and required_status_checks refuse and unknown rule types emit a removal plan line", async () => {
  const malformedPulls: readonly unknown[] = [
    [null],
    [{}],
    [{ head: null }],
    [{ head: {} }],
    [{ head: { sha: "" } }],
    [{ head: { sha: "   " } }],
    [{ head: { sha: 42 } }],
    [{ head: { sha: "abc1234" } }, { head: {} }],
  ];
  for (const pulls of malformedPulls) {
    const state = loadFixture("template-settings.json");
    Reflect.set(state, "pulls", pulls);
    const result = await readLiveSettings(
      createFixtureSeam(state),
      templateSlug,
      templateDefinition,
    );
    expectUnreadable(result, "pulls.head.sha");
  }

  const malformedChecks: readonly unknown[] = [
    [null],
    ["check"],
    [{}],
    [{ context: 123 }],
    [{ context: "   " }],
    [{ context: "check", integration_id: "15368" }],
    [{ context: "check", integration_id: -1 }],
    [{ context: "check", integration_id: 1.5 }],
    [{ context: "check", integration_id: true }],
  ];
  for (const checks of malformedChecks) {
    const state = loadFixture("template-settings.json");
    const checksRule = rulesArrayOf(state).find(
      (rule) => rule["type"] === "required_status_checks",
    );
    const params = checksRule?.["parameters"] as Record<string, unknown>;
    params["required_status_checks"] = checks;
    const result = await readLiveSettings(
      createFixtureSeam(state),
      templateSlug,
      templateDefinition,
    );
    expectUnreadable(result, "required_status_checks");
  }

  const unknownRuleTypes = [
    "required_signatures",
    "creation",
    "update",
    "required_linear_history",
    "commit_message_pattern",
  ] as const;
  for (const ruleType of unknownRuleTypes) {
    const state = loadFixture("template-settings.json");
    rulesArrayOf(state).push({ type: ruleType });
    const planned = await planRepositorySettings(
      ROOT,
      createFixtureSeam(state),
      templateSlug,
    );
    expect(planned.ok).toBe(true);
    if (!planned.ok) continue;
    expect(
      planned.plan.differences.some(
        (diff) => diff.field === `ruleset.rules.${ruleType}`,
      ),
    ).toBe(true);
    expect(
      planned.plan.warnings.some(
        (line) =>
          line.includes(ruleType) && line.toLowerCase().includes("remove"),
      ),
    ).toBe(true);
  }
});

test("404 from automated-security-fixes reads as off only when permissions.admin is true and refuses otherwise", async () => {
  const make404Seam = (admin: boolean) => {
    const state = loadFixture("template-settings.json");
    state.repository["permissions"] = { admin, push: true, pull: true };
    state.endpoint_errors = {
      "/automated-security-fixes": { status: 404, message: "Not Found" },
    };
    return createFixtureSeam(state);
  };

  const adminResult = await readLiveSettings(
    make404Seam(true),
    templateSlug,
    templateDefinition,
  );
  expect(adminResult.ok).toBe(true);
  if (adminResult.ok) {
    expect(adminResult.live.security.automated_security_fixes).toBe(false);
  }

  const nonAdminResult = await readLiveSettings(
    make404Seam(false),
    templateSlug,
    templateDefinition,
  );
  expect(nonAdminResult.ok).toBe(false);
  if (!nonAdminResult.ok) {
    expect(nonAdminResult.kind).toBe("unreadable-field");
    expect(nonAdminResult.message).toContain(
      "/repos/nathanvale/agent-repo-template/automated-security-fixes",
    );
    expect(nonAdminResult.repair).toContain("admin");
    expect(nonAdminResult.repair).toContain("bun run repo-settings");
  }
});
