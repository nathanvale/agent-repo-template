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
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { REPOSITORY_SETTINGS_FILES } from "../../support/recipe-copies.ts";
import { repoSettingsApplyCommand } from "../../../src/repository-settings/command.ts";
import { repoSettingsCommand } from "../../../src/repository-settings/command.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import {
  commandSeam,
  type SettingsSeam,
} from "../../../src/repository-settings/github-seam.ts";
import {
  planRepositorySettings,
  readRuleSuites,
} from "../../../src/repository-settings/settings-apply.ts";
import { applyRepositorySettings } from "../../support/shipped-repo-settings.ts";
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

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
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
  cpSync(
    join(ROOT, "generated-repository", "scripts", "refusal-entry.ts"),
    join(genTemp, "scripts", "refusal-entry.ts"),
  );
  for (const name of REPOSITORY_SETTINGS_FILES) {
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
  expect(
    genRun.exitCode,
    `${genRun.stderr.toString()}${genRun.stdout.toString()}`,
  ).toBe(3);
  expect(genRun.stderr.toString()).toContain("Repair:");
});

test("repo-settings --plan and apply both refuse a candidate ruleset with the same cause and make no write", async () => {
  const state = loadFixture("settings-drift.json");
  const [templateRuleset] =
    loadFixture("template-settings.json").rulesets ?? [];
  if (templateRuleset === undefined)
    throw new Error("template-settings.json fixture has no ruleset");
  state.rulesets = [{ ...templateRuleset, id: 28216365, name: "main branch" }];
  const inner = createFixtureSeam(state);
  const writes: string[] = [];
  const run = buildApplyRunner({
    request: async (method, endpoint, payload) => {
      if (method !== "GET") writes.push(`${method} ${endpoint}`);
      return await inner.request(method, endpoint, payload);
    },
  });
  const target = ["--root", ROOT, "--repo", "nathanvale/throwaway-repo"];
  const refusal = {
    exitCode: 3,
    envelope: {
      result: {
        outcome: "refused",
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_CANDIDATE_RULESET",
        transactionState: "unchanged",
        bindings: { repo: "nathanvale/throwaway-repo", root: ROOT },
      },
    },
  };

  const planned = await run(["repo-settings", "--plan", ...target]);
  const applied = await run(["repo-settings", "apply", ...target]);

  expect(planned).toMatchObject(refusal);
  expect(applied).toMatchObject(refusal);
  for (const outcome of [planned, applied]) {
    expect(outcome.kind).toBe("envelope");
    if (outcome.kind === "envelope")
      expect(outcome.envelope.message).toContain(
        'ruleset "main branch" (id 28216365)',
      );
  }
  expect(writes).toEqual([]);
});
