import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPOSITORY_SETTINGS_FILES } from "../../support/recipe-copies.ts";
import { repositorySettingsDriftChecks } from "../../../src/repository-settings/repository-settings.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import {
  commandSeam,
  originRepositoryTarget,
  resolveRepositoryTarget,
  type SettingsSeam,
} from "../../../src/repository-settings/github-seam.ts";
import { planRepositorySettings } from "../../../src/repository-settings/settings-apply.ts";
import { applyRepositorySettings } from "../../support/shipped-repo-settings.ts";
import { SETTINGS_DEFINITION_FILE } from "../../../src/repository-settings/settings-definition.ts";
import { workflowChecks } from "../../support/workflow-checks.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { inherited } from "../../support/git-fixture.ts";
import { ownedFolders, writeExecutable } from "../../support/fixture-files.ts";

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

test("template apply Repairs name repo-settings apply while a generated repository's Repair names --apply", async () => {
  const seam = createFixtureSeam(loadFixture("apply-refusal.json"));
  const templateRefusal = await applyRepositorySettings(
    ROOT,
    seam,
    throwawaySlug,
  );
  expect(templateRefusal.ok).toBe(false);
  if (templateRefusal.ok) return;
  expect(templateRefusal.repair).toContain("bun run repo-settings apply");
  expect(templateRefusal.repair).not.toContain("--apply");

  const tempRepo = folder("generated-repo-settings-repair-");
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
  const scriptPath = join(scriptsDir, "repo-settings.ts");
  const refusalFixture = join(fixturesDir, "apply-refusal.json");
  const generatedRefusal = Bun.spawnSync(
    [
      process.execPath,
      scriptPath,
      "--apply",
      "--root",
      ROOT,
      "--repo",
      "nathanvale/throwaway-repo",
      "--fixtures",
      refusalFixture,
    ],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(
    generatedRefusal.exitCode,
    `${generatedRefusal.stderr.toString()}${generatedRefusal.stdout.toString()}`,
  ).toBe(3);
  expect(generatedRefusal.stderr.toString()).toContain(
    `Repair: sign in as an account with admin on nathanvale/throwaway-repo, then rerun bun run repo-settings --apply --repo nathanvale/throwaway-repo --root ${ROOT} --fixtures ${refusalFixture}.`,
  );

  const driftedState = loadFixture("template-settings.json");
  driftedState.repository["allow_merge_commit"] = true;
  const generatedWarnings = await repositorySettingsDriftChecks(ROOT, {
    seam: createFixtureSeam(driftedState),
    slug: templateSlug,
    applyCommand: "bun run repo-settings --apply",
  });
  expect(generatedWarnings[0]?.detail).toContain(
    "Repair: run bun run repo-settings --apply.",
  );
});

function copySettingsRoot(prefix: string): string {
  const dir = folder(prefix);
  cpSync(
    join(ROOT, SETTINGS_DEFINITION_FILE),
    join(dir, SETTINGS_DEFINITION_FILE),
  );
  mkdirSync(join(dir, ".github", "workflows"), { recursive: true });
  cpSync(
    join(ROOT, ".github", "workflows", "ci.yml"),
    join(dir, ".github", "workflows", "ci.yml"),
  );
  return dir;
}

function initGitRemote(
  prefix: string,
  fetchUrl: string,
  pushUrl?: string,
): string {
  const dir = folder(prefix);
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir, env: inherited() });
  Bun.spawnSync(["git", "remote", "add", "origin", fetchUrl], {
    cwd: dir,
    env: inherited(),
  });
  if (pushUrl !== undefined) {
    Bun.spawnSync(["git", "remote", "set-url", "--push", "origin", pushUrl], {
      cwd: dir,
      env: inherited(),
    });
  }
  return dir;
}

test("git target discovery strips GIT_DIR, aligns Doctor with apply on split remotes, and binds gh api to github.com", async () => {
  const realRepo = initGitRemote(
    "real-origin-",
    "https://github.com/owner/fetch-repo.git",
    "https://github.com/owner/push-repo.git",
  );
  const decoyRepo = initGitRemote(
    "decoy-origin-",
    "https://github.com/other/wrong-repo.git",
  );
  const poisonedEnv = {
    ...process.env,
    GIT_DIR: join(decoyRepo, ".git"),
    GIT_COMMON_DIR: join(decoyRepo, ".git"),
  };

  expect(originRepositoryTarget(realRepo, poisonedEnv)).toEqual({
    repositoryOwner: "owner",
    name: "push-repo",
  });
  expect(resolveRepositoryTarget(realRepo, undefined, poisonedEnv)).toEqual({
    repositoryOwner: "owner",
    name: "push-repo",
  });
  const echoGh = writeExecutable(
    folder("fake-gh-arguments-"),
    "gh",
    [
      "printf '['",
      "sep=''",
      `for arg in "$@"; do printf '%s"%s"' "$sep" "$arg"; sep=','; done`,
      "printf ']'",
    ].join("\n"),
  );
  const echoSeam = commandSeam(realRepo, process.env, echoGh);
  const read = await echoSeam.request("GET", "/repos/owner/repo");
  expect(read.body).toContain("--hostname");
  const written = await echoSeam.request("PATCH", "/repos/owner/repo", {});
  const args: unknown[] = Array.isArray(written.body) ? written.body : [];
  expect(args[args.indexOf("--hostname") + 1]).toBe("github.com");
  expect(args).toContain("--input");
});

test("definition rejects invalid workflow permissions before any write", async () => {
  const tempRoot = copySettingsRoot("bad-workflow-perm-");
  const raw = JSON.parse(
    readFileSync(join(tempRoot, SETTINGS_DEFINITION_FILE), "utf8"),
  ) as Record<string, unknown>;
  const actions = raw["actions"] as Record<string, unknown>;
  actions["default_workflow_permissions"] = "readonly";
  writeFileSync(
    join(tempRoot, SETTINGS_DEFINITION_FILE),
    JSON.stringify(raw, null, 2),
  );

  const planned = await planRepositorySettings(
    tempRoot,
    createFixtureSeam(loadFixture("settings-drift.json")),
    throwawaySlug,
  );
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("invalid-definition");
  expect(planned.message).toContain("default_workflow_permissions");
});

test("workflowChecks matches matrix includes against original axes, keeps added rows separate, and refuses invalid jobs or dynamic matrices", () => {
  const colorWorkflow = [
    "jobs:",
    "  pet:",
    "    name: pet (${{ matrix.animal }}, ${{ matrix.color }})",
    "    strategy:",
    "      matrix:",
    "        animal: [cat, dog]",
    "        include:",
    "          - color: green",
    "          - animal: cat",
    "            color: pink",
  ].join("\n");
  expect(workflowChecks(colorWorkflow)).toEqual([
    "pet (cat, pink)",
    "pet (dog, green)",
  ]);

  const fruitWorkflow = [
    "jobs:",
    "  pick:",
    "    strategy:",
    "      matrix:",
    "        fruit: [apple]",
    "        include:",
    "          - fruit: banana",
    "          - fruit: banana",
    "            animal: cat",
  ].join("\n");
  expect(workflowChecks(fruitWorkflow)).toEqual([
    "pick (apple)",
    "pick (banana)",
    "pick (banana, cat)",
  ]);

  const dynamicMatrix = [
    "jobs:",
    "  build:",
    "    strategy:",
    "      matrix: ${{ fromJSON(needs.prepare.outputs.matrix) }}",
  ].join("\n");
  expect(() => workflowChecks(dynamicMatrix)).toThrow(/build.*Repair:/);

  const nullJob = ["jobs:", "  broken: null"].join("\n");
  expect(() => workflowChecks(nullJob)).toThrow(/broken.*Repair:/);
});

async function expectUnreadablePlan(
  seam: SettingsSeam,
  fieldFragment: string,
): Promise<void> {
  const outcome = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.kind).toBe("unreadable-field");
    expect(outcome.message).toContain(fieldFragment);
  }
}

test("plan refuses missing bypass_actors, malformed rule parameters, and malformed ruleset lists", async () => {
  const missingBypass = loadFixture("template-settings.json");
  delete missingBypass.rulesets?.[0]?.["bypass_actors"];
  await expectUnreadablePlan(
    createFixtureSeam(missingBypass),
    "ruleset.bypass_actors",
  );

  const missingCopilotParams = loadFixture("template-settings.json");
  const rules = missingCopilotParams.rulesets?.[0]?.["rules"] as Record<
    string,
    unknown
  >[];
  const copilot = rules.find((rule) => rule["type"] === "copilot_code_review");
  if (copilot !== undefined) delete copilot["parameters"];
  await expectUnreadablePlan(
    createFixtureSeam(missingCopilotParams),
    "copilot_code_review.parameters",
  );

  const baseSeam = createFixtureSeam(loadFixture("template-settings.json"));
  const malformedListSeam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (endpoint.includes("/rulesets?")) return { status: 200, body: {} };
      return await baseSeam.request(method, endpoint, payload);
    },
  };
  await expectUnreadablePlan(malformedListSeam, "rulesets");
});

test("plan paginates past 100 rulesets to find the configured ruleset", async () => {
  const pagedState = loadFixture("template-settings.json");
  const targetRuleset = pagedState.rulesets?.[0];
  expect(targetRuleset).toBeDefined();
  if (targetRuleset === undefined) return;
  const filler = Array.from({ length: 105 }, (_, index) => ({
    ...targetRuleset,
    id: 10_000 + index,
    name: `other-${String(index)}`,
  }));
  pagedState.rulesets = [...filler, targetRuleset];
  const pagedRes = await planRepositorySettings(
    ROOT,
    createFixtureSeam(pagedState),
    templateSlug,
  );
  expect(pagedRes.ok).toBe(true);
  if (pagedRes.ok) {
    expect(pagedRes.plan.rulesetAction).toBe("none");
    expect(pagedRes.plan.matchedRulesetId).toBe(27489633);
  }
});

test("apply uses the planned definition and check contexts across intervening disk edits and always runs read-back", async () => {
  const tempRoot = copySettingsRoot("intervening-edit-");
  const drifted = loadFixture("settings-drift.json");
  const inner = createFixtureSeam(drifted);
  let wroteRetention: number | undefined;
  let planReadsFinished = false;
  const seam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (
        method === "GET" &&
        endpoint.endsWith("/artifact-and-log-retention") &&
        !planReadsFinished
      ) {
        planReadsFinished = true;
        const edited = JSON.parse(
          readFileSync(join(tempRoot, SETTINGS_DEFINITION_FILE), "utf8"),
        ) as Record<string, unknown>;
        (edited["actions"] as Record<string, unknown>)[
          "artifact_and_log_retention_days"
        ] = 60;
        writeFileSync(
          join(tempRoot, SETTINGS_DEFINITION_FILE),
          JSON.stringify(edited, null, 2),
        );
      }
      if (
        method === "PUT" &&
        endpoint.endsWith("/artifact-and-log-retention")
      ) {
        wroteRetention = (payload as { days?: number }).days;
        writeFileSync(
          join(tempRoot, ".github", "workflows", "ci.yml"),
          "jobs:\n  renamed-after-write:\n    steps: []\n",
        );
      }
      return await inner.request(method, endpoint, payload);
    },
  };

  const applied = await applyRepositorySettings(tempRoot, seam, throwawaySlug);
  expect(applied.ok).toBe(true);
  expect(wroteRetention).toBe(30);

  const cleanState = loadFixture("template-settings.json");
  const cleanInner = createFixtureSeam(cleanState);
  let retentionReads = 0;
  const zeroWriteDriftSeam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (
        method === "GET" &&
        endpoint.endsWith("/artifact-and-log-retention")
      ) {
        retentionReads += 1;
        if (retentionReads === 2) {
          cleanState.artifact_and_log_retention = { days: 90 };
        }
      }
      return await cleanInner.request(method, endpoint, payload);
    },
  };
  const zeroWriteResult = await applyRepositorySettings(
    ROOT,
    zeroWriteDriftSeam,
    templateSlug,
  );
  expect(zeroWriteResult.ok).toBe(false);
  if (!zeroWriteResult.ok) {
    expect(zeroWriteResult.kind).toBe("readback-mismatch");
  }
});
