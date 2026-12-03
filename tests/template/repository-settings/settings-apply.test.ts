import { expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../../../src/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { repoSettingsApplyCommand } from "../../../src/repository-settings/apply-command.ts";
import { repoSettingsCommand } from "../../../src/repository-settings/command.ts";
import { repositorySettingsDriftChecks } from "../../../src/repository-settings/doctor-drift.ts";
import {
  commandSeam,
  commandSeamArguments,
  createFixtureSeam,
  type FixtureState,
  originRepositoryTarget,
  resolveRepositoryTarget,
  type SettingsSeam,
} from "../../../src/repository-settings/github-seam.ts";
import {
  applyRepositorySettings,
  planRepositorySettings,
  readRuleSuites,
} from "../../../src/repository-settings/settings-apply.ts";
import {
  SETTINGS_DEFINITION_FILE,
  workflowChecks,
} from "../../../src/repository-settings/settings-definition.ts";
import { pendingIdentity } from "../../../src/state-home.ts";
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
      join(fixturesDir, "apply-refusal.json"),
    ],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(generatedRefusal.exitCode).toBe(3);
  expect(generatedRefusal.stderr.toString()).toContain(
    "Repair: sign in as an account with admin on nathanvale/throwaway-repo, then rerun bun run repo-settings --apply.",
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
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir });
  Bun.spawnSync(["git", "remote", "add", "origin", fetchUrl], { cwd: dir });
  if (pushUrl !== undefined) {
    Bun.spawnSync(["git", "remote", "set-url", "--push", "origin", pushUrl], {
      cwd: dir,
    });
  }
  return dir;
}

function buildApplyRunner(seam?: SettingsSeam) {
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

test("git target discovery strips GIT_DIR, aligns Doctor with apply on split remotes, and binds gh api to github.com", () => {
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
  expect(commandSeamArguments("GET", "/repos/owner/repo", false)).toContain(
    "--hostname",
  );
  const args = commandSeamArguments("PATCH", "/repos/owner/repo", true);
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

test("plan refuses missing bypass_actors, malformed rule parameters, and malformed ruleset lists while paginating past 100 rulesets", async () => {
  const missingBypass = loadFixture("template-settings.json");
  if (missingBypass.rulesets?.[0] !== undefined) {
    delete missingBypass.rulesets[0]["bypass_actors"];
  }
  const bypassRes = await planRepositorySettings(
    ROOT,
    createFixtureSeam(missingBypass),
    templateSlug,
  );
  expect(bypassRes.ok).toBe(false);
  if (!bypassRes.ok) {
    expect(bypassRes.kind).toBe("unreadable-field");
    expect(bypassRes.message).toContain("ruleset.bypass_actors");
  }

  const missingCopilotParams = loadFixture("template-settings.json");
  const rules = missingCopilotParams.rulesets?.[0]?.["rules"] as Record<
    string,
    unknown
  >[];
  const copilot = rules.find((rule) => rule["type"] === "copilot_code_review");
  if (copilot !== undefined) delete copilot["parameters"];
  const copilotRes = await planRepositorySettings(
    ROOT,
    createFixtureSeam(missingCopilotParams),
    templateSlug,
  );
  expect(copilotRes.ok).toBe(false);
  if (!copilotRes.ok) {
    expect(copilotRes.kind).toBe("unreadable-field");
    expect(copilotRes.message).toContain("copilot_code_review.parameters");
  }

  const baseSeam = createFixtureSeam(loadFixture("template-settings.json"));
  const malformedListSeam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (endpoint.includes("/rulesets?")) return { status: 200, body: {} };
      return await baseSeam.request(method, endpoint, payload);
    },
  };
  const malformedRes = await planRepositorySettings(
    ROOT,
    malformedListSeam,
    templateSlug,
  );
  expect(malformedRes.ok).toBe(false);
  if (!malformedRes.ok) {
    expect(malformedRes.kind).toBe("unreadable-field");
    expect(malformedRes.message).toContain("rulesets");
  }

  const pagedState = loadFixture("template-settings.json");
  const targetRuleset = pagedState.rulesets?.[0];
  if (targetRuleset !== undefined) {
    const filler = Array.from({ length: 105 }, (_, index) => ({
      ...targetRuleset,
      id: 10_000 + index,
      name: `other-${String(index)}`,
    }));
    pagedState.rulesets = [...filler, targetRuleset];
  }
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

test("apply handoff binds target repo and root, reports unresolved cases via pending, and normalizes lock keys by case", async () => {
  const ignored = loadFixture("settings-drift.json");
  ignored.ignore_writes = true;
  const run = buildApplyRunner(createFixtureSeam(ignored));

  const mismatch = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "Owner/Sandbox",
  ]);
  expect(mismatch).toMatchObject({
    exitCode: 3,
    envelope: {
      result: {
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH",
        handoff: {
          inspect: [
            { kind: "command", command: pendingIdentity, args: [] },
            {
              kind: "command",
              command: "bun-typescript-template.repo-settings",
              args: ["--plan", "--repo", "Owner/Sandbox", "--root", ROOT],
            },
            {
              kind: "instruction",
              text: "Inspect the repository settings on GitHub and rerun bun run repo-settings --plan.",
            },
          ],
        },
      },
    },
  });

  const pendingResult = await run(["pending"]);
  expect(pendingResult).toMatchObject({
    exitCode: 0,
    envelope: {
      result: {
        data: {
          unfinished: [{ scope: ["repository owner/sandbox"] }],
        },
      },
    },
  });

  ignored.ignore_writes = false;
  const resumedDifferentCase = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "owner/sandbox",
  ]);
  expect(resumedDifferentCase).toMatchObject({
    exitCode: 0,
    envelope: {
      result: {
        causeCode: "SUCCESS_COMPLETED",
        transactionState: "completed",
      },
    },
  });

  const pendingAfterResume = await run(["pending"]);
  expect(pendingAfterResume).toMatchObject({
    exitCode: 0,
    envelope: {
      result: {
        data: { unfinished: [] },
      },
    },
  });
});

test("review fixes: fail closed on unreadable admin, candidate ruleset detail, non-array rule suites, malformed gh JSON, write-failure read-back, and bad fixtures", async () => {
  const missingAdmin = loadFixture("template-settings.json");
  delete missingAdmin.repository["permissions"];
  const adminOutcome = await planRepositorySettings(
    ROOT,
    createFixtureSeam(missingAdmin),
    templateSlug,
  );
  expect(adminOutcome).toMatchObject({
    ok: false,
    kind: "unreadable-field",
  });

  const nonArraySuites: SettingsSeam = {
    request: async () => {
      await Promise.resolve();
      return { status: 200, body: { unexpected: true } };
    },
  };
  expect(await readRuleSuites(nonArraySuites, templateSlug)).toMatchObject({
    ok: false,
    kind: "unreadable-field",
  });

  const failedCandidateState = loadFixture("template-settings.json");
  failedCandidateState.rulesets = [
    { id: 99, name: "Other ruleset", source_type: "Repository" },
  ];
  failedCandidateState.endpoint_errors = {
    "/repos/nathanvale/agent-repo-template/rulesets/99": {
      status: 500,
      message: "internal error",
    },
  };
  expect(
    await planRepositorySettings(
      ROOT,
      createFixtureSeam(failedCandidateState),
      templateSlug,
    ),
  ).toMatchObject({ ok: false, kind: "api-failed" });

  const driftState = loadFixture("settings-drift.json");
  const driftInner = createFixtureSeam(driftState);
  let repoGets = 0;
  const writeFailSeam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (method === "GET" && endpoint === "/repos/nathanvale/throwaway-repo")
        repoGets += 1;
      if (method === "POST" && endpoint.endsWith("/rulesets"))
        return { status: 500, body: null, message: "ruleset write failed" };
      return await driftInner.request(method, endpoint, payload);
    },
  };
  const writeFailOutcome = await applyRepositorySettings(
    ROOT,
    writeFailSeam,
    throwawaySlug,
  );
  expect(writeFailOutcome.ok).toBe(false);
  expect(repoGets).toBe(2);
  if (!writeFailOutcome.ok) {
    expect(writeFailOutcome.kind).toBe("api-failed");
    expect(writeFailOutcome.remaining?.length ?? 0).toBeGreaterThan(0);
  }

  const fakeBin = folder("fake-gh-bin-");
  const fakeGh = join(fakeBin, "gh");
  writeFileSync(fakeGh, "#!/bin/sh\nprintf '{truncated'\n");
  chmodSync(fakeGh, 0o755);
  const seamResult = await commandSeam(ROOT, {
    PATH: `${fakeBin}:/bin:/usr/bin`,
  }).request("GET", "/repos/nathanvale/agent-repo-template");
  expect(seamResult.status).toBe(0);
  expect(seamResult.message).toContain("invalid JSON");

  const badFixture = join(folder("bad-fixtures"), "missing.json");
  const run = buildApplyRunner(undefined);
  const cliPlanBad = await run([
    "repo-settings",
    "--plan",
    "--root",
    ROOT,
    "--repo",
    "nathanvale/agent-repo-template",
    "--fixtures",
    badFixture,
  ]);
  expect(cliPlanBad).toMatchObject({
    exitCode: 3,
    envelope: {
      result: {
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
      },
    },
  });
  const cliApplyBad = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "nathanvale/agent-repo-template",
    "--fixtures",
    badFixture,
  ]);
  expect(cliApplyBad).toMatchObject({
    exitCode: 3,
    envelope: {
      result: {
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
      },
    },
  });

  const genTemp = folder("gen-bad-fixtures");
  mkdirSync(join(genTemp, "scripts", "repository-settings"), {
    recursive: true,
  });
  cpSync(
    join(ROOT, "generated-repository", "scripts", "repo-settings.ts"),
    join(genTemp, "scripts", "repo-settings.ts"),
  );
  for (const name of [
    "github-seam.ts",
    "settings-apply.ts",
    "settings-definition.ts",
    "settings-drift.ts",
    "settings-read.ts",
  ]) {
    cpSync(
      join(ROOT, "src", "repository-settings", name),
      join(genTemp, "scripts", "repository-settings", name),
    );
  }
  const genRun = Bun.spawnSync(
    [
      process.execPath,
      join(genTemp, "scripts", "repo-settings.ts"),
      "--plan",
      "--repo",
      "nathanvale/agent-repo-template",
      "--root",
      ROOT,
      "--fixtures",
      badFixture,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(genRun.exitCode).toBe(3);
  expect(genRun.stderr.toString()).toContain("Repair:");
});
