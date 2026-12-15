import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { REPOSITORY_SETTINGS_FILES } from "../../support/recipe-copies.ts";
import { repoSettingsApplyCommand } from "../../../src/repository-settings/command.ts";
import { repoSettingsCommand } from "../../../src/repository-settings/command.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import { type SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import { planRepositorySettings } from "../../../src/repository-settings/settings-apply.ts";
import { applyRepositorySettings } from "../../support/shipped-repo-settings.ts";
import {
  type BypassActor,
  readSettingsDefinition,
  SETTINGS_DEFINITION_FILE,
} from "../../../src/repository-settings/settings-definition.ts";
import { readLiveSettings } from "../../../src/repository-settings/settings-read.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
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
const templateDefinition = readSettingsDefinition(ROOT);

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
}

function writeSettingsRoot(
  prefix: string,
  mutate: (definition: Record<string, unknown>) => void,
): string {
  const dir = folder(prefix);
  const raw = JSON.parse(
    readFileSync(join(ROOT, SETTINGS_DEFINITION_FILE), "utf8"),
  ) as Record<string, unknown>;
  mutate(raw);
  writeFileSync(
    join(dir, SETTINGS_DEFINITION_FILE),
    `${JSON.stringify(raw, null, 2)}\n`,
  );
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  cpSync(
    join(ROOT, ".github", "workflows", "ci.yml"),
    join(dir, ".github", "workflows", "ci.yml"),
  );
  return dir;
}

function buildGeneratedScript(prefix: string): {
  readonly tempRepo: string;
  readonly scriptPath: string;
} {
  const tempRepo = folder(prefix);
  const scriptsDir = join(tempRepo, "scripts");
  const libDir = join(scriptsDir, "repository-settings");
  mkdirSync(libDir, { recursive: true });
  cpSync(
    join(ROOT, "generated-repository", "scripts", "repo-settings.ts"),
    join(scriptsDir, "repo-settings.ts"),
  );
  cpSync(
    join(ROOT, "generated-repository", "scripts", "refusal-entry.ts"),
    join(scriptsDir, "refusal-entry.ts"),
  );
  for (const file of REPOSITORY_SETTINGS_FILES) {
    cpSync(join(ROOT, "src", "repository-settings", file), join(libDir, file));
  }
  return { tempRepo, scriptPath: join(scriptsDir, "repo-settings.ts") };
}

function buildCliRunner(seam?: SettingsSeam) {
  const stateRoot = join(folder("repo-settings-state-"), "state");
  const state = stateAddon({ root: stateRoot, report: pendingIdentity });
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [
      pendingCommand(state, stateRoot),
      repoSettingsCommand(seam),
      repoSettingsApplyCommand(state, seam),
    ] as const,
    causes: cliCauses,
    state: state.descriptor,
    installedAddons: ["state"],
  });
  return runInProcess(contract, { emergencyRecord: state.emergencyRecord });
}

test("apply refuses [null] in bypass_actors before any write happens", async () => {
  const badRoot = writeSettingsRoot("bad-bypass-null-", (raw) => {
    const ruleset = raw["ruleset"] as Record<string, unknown>;
    ruleset["bypass_actors"] = [null];
  });

  const state = loadFixture("settings-drift.json");
  const inner = createFixtureSeam(state);
  const requests: { method: string; endpoint: string }[] = [];
  const trackingSeam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      requests.push({ method, endpoint });
      return await inner.request(method, endpoint, payload);
    },
  };

  const applied = await applyRepositorySettings(
    badRoot,
    trackingSeam,
    throwawaySlug,
  );
  expect(applied.ok).toBe(false);
  if (applied.ok) return;
  expect(applied.kind).toBe("invalid-definition");
  expect(applied.message).toContain("ruleset.bypass_actors");
  expect(applied.message).toContain("Repair:");
  expect(requests).toEqual([]);
});

test("generated malformed bypass_actors entries are refused and valid entries are accepted", () => {
  const invalidEntries: readonly unknown[] = [
    null,
    "RepositoryRole",
    42,
    [],
    {},
    { actor_type: "" },
    { actor_type: "   " },
    { actor_type: 123 },
    { actor_type: "UnknownActor" },
    { actor_type: "RepositoryRole" },
    { actor_type: "RepositoryRole", actor_id: null },
    { actor_type: "RepositoryRole", actorId: 5 },
    { actor_type: "RepositoryRole", actor_id: "5" },
    { actor_type: "RepositoryRole", actor_id: -1 },
    { actor_type: "RepositoryRole", actor_id: 1.5 },
    { actor_type: "RepositoryRole", actor_id: 5, bypass_mode: "never" },
    { actor_type: "RepositoryRole", actor_id: 5, bypass_mode: 1 },
  ];
  for (const entry of invalidEntries) {
    const badRoot = writeSettingsRoot("bad-bypass-entry-", (raw) => {
      const ruleset = raw["ruleset"] as Record<string, unknown>;
      ruleset["bypass_actors"] = [entry];
    });
    expect(() => readSettingsDefinition(badRoot)).toThrow(
      /ruleset\.bypass_actors.*Repair:/,
    );
  }

  const validEntries: readonly BypassActor[] = [
    { actor_type: "RepositoryRole", actor_id: 5, bypass_mode: "always" },
    { actor_type: "Team", actor_id: 42, bypass_mode: "pull_request" },
    { actor_type: "Integration", actor_id: 15368, bypass_mode: "exempt" },
    { actor_type: "OrganizationAdmin", actor_id: null },
    { actor_type: "DeployKey" },
  ];
  const validRoot = writeSettingsRoot("valid-bypass-entries-", (raw) => {
    const ruleset = raw["ruleset"] as Record<string, unknown>;
    ruleset["bypass_actors"] = validEntries;
  });
  const parsed = readSettingsDefinition(validRoot);
  expect(parsed.ruleset.bypass_actors).toEqual(validEntries);
});

test("live ruleset with exclude: false or malformed conditions.ref_name is refused as unreadable", async () => {
  const state = loadFixture("template-settings.json");
  const ruleset = state.rulesets?.[0];
  if (ruleset === undefined) throw new Error("Expected ruleset in fixture");
  ruleset["conditions"] = {
    ref_name: {
      include: ["~DEFAULT_BRANCH"],
      exclude: false,
    },
  };
  const result = await readLiveSettings(
    createFixtureSeam(state),
    templateSlug,
    templateDefinition,
  );
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.kind).toBe("unreadable-field");
  expect(result.message).toContain("ruleset.conditions.ref_name.exclude");
  expect(result.repair.length).toBeGreaterThan(0);

  const malformedCases: readonly {
    readonly conditions: unknown;
    readonly field: string;
  }[] = [
    { conditions: null, field: "ruleset.conditions" },
    { conditions: [], field: "ruleset.conditions" },
    { conditions: {}, field: "ruleset.conditions.ref_name" },
    { conditions: { ref_name: null }, field: "ruleset.conditions.ref_name" },
    {
      conditions: { ref_name: { include: "~DEFAULT_BRANCH", exclude: [] } },
      field: "ruleset.conditions.ref_name.include",
    },
    {
      conditions: { ref_name: { include: [123], exclude: [] } },
      field: "ruleset.conditions.ref_name.include",
    },
    {
      conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: null } },
      field: "ruleset.conditions.ref_name.exclude",
    },
    {
      conditions: {
        ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [false] },
      },
      field: "ruleset.conditions.ref_name.exclude",
    },
  ];
  for (const testCase of malformedCases) {
    const malformedState = loadFixture("template-settings.json");
    const targetRuleset = malformedState.rulesets?.[0];
    if (targetRuleset === undefined)
      throw new Error("Expected ruleset in fixture");
    targetRuleset["conditions"] = testCase.conditions;
    const outcome = await readLiveSettings(
      createFixtureSeam(malformedState),
      templateSlug,
      templateDefinition,
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) continue;
    expect(outcome.kind).toBe("unreadable-field");
    expect(outcome.message).toContain(testCase.field);
  }
});

test("Repair lines repeat --repo, --root and --fixtures in generated script and template CLI", async () => {
  const { tempRepo, scriptPath } = buildGeneratedScript(
    "repair-flags-generated-",
  );
  const refusalFixture = join(fixturesDir, "apply-refusal.json");

  const applyRefusal = Bun.spawnSync(
    [
      process.execPath,
      scriptPath,
      "--apply",
      "--repo",
      "owner/name",
      "--root",
      ROOT,
      "--fixtures",
      refusalFixture,
    ],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(
    applyRefusal.exitCode,
    `${applyRefusal.stderr.toString()}${applyRefusal.stdout.toString()}`,
  ).toBe(3);
  const applyStderr = applyRefusal.stderr.toString();
  expect(applyStderr).toContain(
    `bun run repo-settings --apply --repo owner/name --root ${ROOT} --fixtures ${refusalFixture}`,
  );

  const unreadableFixturePath = join(tempRepo, "unreadable.json");
  const unreadableState = loadFixture("template-settings.json");
  delete unreadableState.repository["private"];
  writeFileSync(
    unreadableFixturePath,
    `${JSON.stringify(unreadableState, null, 2)}\n`,
  );
  const planRefusal = Bun.spawnSync(
    [
      process.execPath,
      scriptPath,
      "--plan",
      "--repo",
      "owner/name",
      "--root",
      ROOT,
      "--fixtures",
      unreadableFixturePath,
    ],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(
    planRefusal.exitCode,
    `${planRefusal.stderr.toString()}${planRefusal.stdout.toString()}`,
  ).toBe(3);
  const planStderr = planRefusal.stderr.toString();
  expect(planStderr).toContain(
    `bun run repo-settings --repo owner/name --root ${ROOT} --fixtures ${unreadableFixturePath}`,
  );

  const driftState = loadFixture("settings-drift.json");
  const cliRun = buildCliRunner(createFixtureSeam(driftState));
  const cliPlan = await cliRun([
    "repo-settings",
    "--plan",
    "--repo",
    "owner/name",
    "--root",
    ROOT,
  ]);
  expect(cliPlan).toMatchObject({ exitCode: 3 });
  const cliPlanMessage =
    cliPlan.kind === "envelope" ? cliPlan.envelope.message : "";
  expect(cliPlanMessage).toContain(
    `bun run repo-settings apply --repo owner/name --root ${ROOT}`,
  );

  const noAdminState = loadFixture("apply-refusal.json");
  const noAdminRun = buildCliRunner(createFixtureSeam(noAdminState));
  const cliApply = await noAdminRun([
    "repo-settings",
    "apply",
    "--repo",
    "owner/name",
    "--root",
    ROOT,
  ]);
  expect(cliApply).toMatchObject({ exitCode: 3 });
  const cliApplyMessage =
    cliApply.kind === "envelope" ? cliApply.envelope.message : "";
  expect(cliApplyMessage).toContain(
    `bun run repo-settings apply --repo owner/name --root ${ROOT}`,
  );
});

test("404 from automated-security-fixes reads as off and apply turns it on", async () => {
  const state = loadFixture("template-settings.json");
  state.automated_security_fixes = { enabled: false };
  const inner = createFixtureSeam(state);
  const writes: { method: string; endpoint: string }[] = [];
  const seam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (method !== "GET") writes.push({ method, endpoint });
      if (
        method === "GET" &&
        endpoint.endsWith("/automated-security-fixes") &&
        state.automated_security_fixes?.enabled !== true
      ) {
        return {
          status: 404,
          body: { message: "Not Found" },
          message: "Not Found",
        };
      }
      return await inner.request(method, endpoint, payload);
    },
  };

  const planned = await planRepositorySettings(ROOT, seam, throwawaySlug);
  expect(planned.ok).toBe(true);
  if (!planned.ok) return;
  expect(planned.plan.differences).toEqual([
    {
      area: "security",
      field: "security.automated_security_fixes",
      current: false,
      wanted: true,
    },
  ]);
  expect(writes).toEqual([]);

  const applied = await applyRepositorySettings(ROOT, seam, throwawaySlug);
  expect(applied.ok).toBe(true);
  if (!applied.ok) return;
  expect(applied.applied).toBe(1);
  expect(applied.plan.differences).toEqual([]);
  expect(writes).toEqual([
    {
      method: "PUT",
      endpoint: "/repos/nathanvale/throwaway-repo/automated-security-fixes",
    },
  ]);

  for (const status of [403, 500]) {
    const blockedState = loadFixture("template-settings.json");
    blockedState.endpoint_errors = {
      "/automated-security-fixes": { status, message: "Error" },
    };
    const refused = await readLiveSettings(
      createFixtureSeam(blockedState),
      templateSlug,
      templateDefinition,
    );
    expect(refused.ok).toBe(false);
    if (refused.ok) continue;
    expect(refused.kind).toBe("unreadable-field");
    expect(refused.message).toContain("security.automated_security_fixes");
  }
});
