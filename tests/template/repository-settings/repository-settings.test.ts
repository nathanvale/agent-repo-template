import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { command, contractFor, runInProcess, station } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../../../src/causes.ts";
import { noChange, readOnlyDefaults } from "../../../src/command-words.ts";
import { repoSettingsApplyCommand } from "../../../src/repository-settings/apply-command.ts";
import { repoSettingsCommand } from "../../../src/repository-settings/command.ts";
import { repositorySettingsDriftChecks } from "../../../src/repository-settings/doctor-drift.ts";
import {
  createFixtureSeam,
  type FixtureState,
  type SettingsSeam,
} from "../../../src/repository-settings/github-seam.ts";
import {
  applyRepositorySettings,
  readRuleSuites,
  planRepositorySettings,
} from "../../../src/repository-settings/settings-apply.ts";
import {
  workflowChecks,
  SETTINGS_DEFINITION_FILE,
} from "../../../src/repository-settings/settings-definition.ts";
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
    "repository.allow_squash_merge",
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
    "commits",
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

test("doctor drift check warns on planted squash merge drift with Repair, is silent when matching, and never writes", async () => {
  const matching = trackingSeam(loadFixture("template-settings.json"));
  const cleanResults = await repositorySettingsDriftChecks(ROOT, {
    seam: matching.seam,
    slug: templateSlug,
  });
  expect(cleanResults).toEqual([]);
  expect(matching.writes).toEqual([]);

  const driftedState = loadFixture("template-settings.json");
  driftedState.repository["allow_squash_merge"] = true;
  const drifted = trackingSeam(driftedState);
  const warnings = await repositorySettingsDriftChecks(ROOT, {
    seam: drifted.seam,
    slug: templateSlug,
  });
  expect(warnings).toEqual([
    {
      status: "WARN",
      check: "repo-settings:repository.allow_squash_merge",
      detail:
        "GitHub setting drifted: repository.allow_squash_merge: true -> false. Repair: run bun run repo-settings apply.",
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

test("plan warns on renamed ruleset with same target and conditions and on unknown required checks", async () => {
  const state = loadFixture("template-settings.json");
  if (state.rulesets?.[0] !== undefined) {
    state.rulesets[0]["name"] = "default-branch-renamed";
  }
  state.check_runs = { check_runs: [{ name: "check" }] };
  const { seam } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.rulesetAction).toBe("create");
  expect(
    planned.plan.warnings.some((line) =>
      line.includes("default-branch-renamed"),
    ),
  ).toBe(true);
  expect(
    planned.plan.warnings.some((line) => line.includes('"upgrade-gate"')),
  ).toBe(true);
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
  repo["allow_squash_merge"] = true;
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

test("workflowChecks applies matrix exclude and include semantics", () => {
  const workflow = [
    "name: Matrix CI",
    "on: [pull_request]",
    "jobs:",
    "  test:",
    "    strategy:",
    "      matrix:",
    "        os: [ubuntu, macos]",
    "        node: [20, 22]",
    "        exclude:",
    "          - os: macos",
    "            node: 20",
    "        include:",
    "          - os: ubuntu",
    "            node: 22",
    "            extra: true",
    "          - os: windows",
    "            node: 22",
    "    steps: []",
    "  include_only:",
    "    strategy:",
    "      matrix:",
    "        include:",
    "          - target: alpha",
    "          - target: beta",
    "    steps: []",
  ].join("\n");
  expect(workflowChecks(workflow)).toEqual([
    "include_only (alpha)",
    "include_only (beta)",
    "test (macos, 22)",
    "test (ubuntu, 20)",
    "test (ubuntu, 22)",
    "test (windows, 22)",
  ]);
});

test("plan probes recent pull-request check runs so pull_request-only jobs do not emit false warnings", async () => {
  const state = loadFixture("template-settings.json");
  state.check_runs = {
    check_runs: [
      { name: "check" },
      { name: "test (1)" },
      { name: "test (2)" },
      { name: "test (3)" },
    ],
  };
  state.pulls = [{ head: { sha: "abc1234" } }];
  state.commit_check_runs = {
    abc1234: {
      check_runs: [
        { name: "commits" },
        { name: "fault-replay" },
        { name: "upgrade-gate" },
      ],
    },
  };
  const { seam } = trackingSeam(state);
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.warnings).toEqual([]);
});

test("explain refuses non-200 rule-suite detail responses instead of returning empty evaluations", async () => {
  const state = loadFixture("failed-rule-suite.json");
  delete state.rule_suite_details?.["7701"];
  const explained = await readRuleSuites(
    createFixtureSeam(state),
    templateSlug,
  );
  expect(explained.ok).toBe(false);
  if (explained.ok) return;
  expect(explained.kind).toBe("api-failed");
  expect(explained.message).toContain("7701");
  expect(explained.repair).toContain("--explain");
});

test("repo-settings apply runs as a changing command with transaction proof and read-back", async () => {
  const stateDir = folder("repo-settings-state-");
  const reportIdentity = "bun-typescript-template.pin.verify" as const;
  const state = stateAddon({
    root: join(stateDir, "state"),
    report: reportIdentity,
  });
  const reportCommand = command({
    identity: reportIdentity,
    route: ["pin", "verify"],
    summary: "Report unfinished state cases.",
    input: {
      arguments: [],
      options: [],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: reportIdentity,
        causeCode: "SUCCESS_UNCHANGED",
        trigger: "Reported unfinished state cases.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Inspect any unfinished cases before retrying.",
          },
        },
        repairAction: null,
        independentObservable: `${reportIdentity}:ok`,
      }),
    ],
    run: (_input, context) =>
      context.result(
        { commandIdentity: reportIdentity, causeCode: "SUCCESS_UNCHANGED" },
        { message: "ok", data: { unfinished: [] }, effects: noChange },
      ),
  });

  const fixtureState = loadFixture("settings-drift.json");
  const { seam } = trackingSeam(fixtureState);
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [
      reportCommand,
      repoSettingsCommand(seam),
      repoSettingsApplyCommand(state, seam),
    ] as const,
    causes: cliCauses,
    state: state.descriptor,
    installedAddons: ["state"],
  });
  const run = runInProcess(contract, {
    emergencyRecord: state.emergencyRecord,
  });

  const rejectedFlag = await run(["repo-settings", "--apply"]);
  expect(rejectedFlag).toMatchObject({ exitCode: 2 });

  const applied = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "nathanvale/throwaway-repo",
  ]);
  expect(applied).toMatchObject({
    exitCode: 0,
    envelope: {
      result: {
        outcome: "success",
        causeCode: "SUCCESS_COMPLETED",
        effectClass: "external",
        transactionState: "completed",
        effects: { completed: ["repository-settings.apply"] },
      },
    },
  });

  const clean = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "nathanvale/throwaway-repo",
  ]);
  expect(clean).toMatchObject({
    exitCode: 0,
    envelope: {
      result: {
        outcome: "success",
        causeCode: "SUCCESS_COMPLETED",
        transactionState: "completed",
        data: { applied: 0 },
      },
    },
  });
});

test("generated-repository repo-settings script refuses conflicting mode flags and missing option values", () => {
  const tempRepo = folder("generated-repo-settings-");
  const scriptsDir = join(tempRepo, "scripts");
  const libDir = join(scriptsDir, "repository-settings");
  mkdirSync(libDir, { recursive: true });
  cpSync(
    join(ROOT, "generated-repository", "scripts", "repo-settings.ts"),
    join(scriptsDir, "repo-settings.ts"),
  );
  for (const file of [
    "github-seam.ts",
    "settings-definition.ts",
    "settings-drift.ts",
    "settings-read.ts",
    "settings-apply.ts",
  ]) {
    cpSync(join(ROOT, "src", "repository-settings", file), join(libDir, file));
  }
  const scriptPath = join(scriptsDir, "repo-settings.ts");

  const conflicting = Bun.spawnSync(
    [process.execPath, scriptPath, "--plan", "--apply"],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(conflicting.exitCode).toBe(2);
  expect(conflicting.stderr.toString()).toContain("Conflicting mode flags");
  expect(conflicting.stderr.toString()).toContain("Repair:");

  const missingFixtures = Bun.spawnSync(
    [process.execPath, scriptPath, "--plan", "--fixtures"],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(missingFixtures.exitCode).toBe(2);
  expect(missingFixtures.stderr.toString()).toContain(
    "Missing value for --fixtures",
  );
  expect(missingFixtures.stderr.toString()).toContain("Repair:");

  const missingRepoBeforeFlag = Bun.spawnSync(
    [process.execPath, scriptPath, "--repo", "--plan"],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(missingRepoBeforeFlag.exitCode).toBe(2);
  expect(missingRepoBeforeFlag.stderr.toString()).toContain(
    "Missing value for --repo",
  );
});
