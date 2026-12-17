import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { pendingCommand } from "../../../src/pending/command.ts";
import {
  repoSettingsApplyCommand,
  repoSettingsCommand,
} from "../../../src/repository-settings/command.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import type { SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import { checkLiveRuleset } from "../../../src/repository-settings/ruleset-record.ts";
import {
  readSettingsDefinition,
  SETTINGS_DEFINITION_FILE,
} from "../../../src/repository-settings/settings-definition.ts";
import { readLiveSettings } from "../../../src/repository-settings/settings-read.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { REPOSITORY_SETTINGS_FILES } from "../../support/recipe-copies.ts";
import { applyRepositorySettings } from "../../support/shipped-repo-settings.ts";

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

function buildApplyRunner(seam: SettingsSeam) {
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

test("settings definition refuses [null] and malformed required_reviewers with Repair lines and accepts valid entries", () => {
  const invalidReviewers: readonly unknown[] = [
    null,
    "team",
    {},
    {
      file_patterns: [],
      minimum_approvals: 1,
      reviewer: { id: 10, type: "Team" },
    },
    {
      file_patterns: ["   "],
      minimum_approvals: 1,
      reviewer: { id: 10, type: "Team" },
    },
    {
      file_patterns: ["src/**"],
      minimum_approvals: -1,
      reviewer: { id: 10, type: "Team" },
    },
    {
      file_patterns: ["src/**"],
      minimum_approvals: 1,
      reviewer: null,
    },
    {
      file_patterns: ["src/**"],
      minimum_approvals: 1,
      reviewer: { id: -1, type: "Team" },
    },
    {
      file_patterns: ["src/**"],
      minimum_approvals: 1,
      reviewer: { id: 10, type: "User" },
    },
    {
      file_patterns: ["src/**"],
      minimum_approvals: 1,
      reviewer: { id: 10, type: "Team", extra: true },
    },
    {
      file_patterns: ["src/**"],
      minimum_approvals: 1,
      reviewer: { id: 10, type: "Team" },
      extra: true,
    },
  ];
  for (const entry of invalidReviewers) {
    const badRoot = writeSettingsRoot("bad-reviewer-", (raw) => {
      const pr = (raw["ruleset"] as Record<string, unknown>)[
        "pull_request"
      ] as Record<string, unknown>;
      pr["required_reviewers"] = [entry];
    });
    expect(() => readSettingsDefinition(badRoot)).toThrow(
      /required_reviewers\[0\].*Repair:/,
    );
  }

  const validRoot = writeSettingsRoot("valid-reviewer-", (raw) => {
    const pr = (raw["ruleset"] as Record<string, unknown>)[
      "pull_request"
    ] as Record<string, unknown>;
    pr["required_reviewers"] = [
      {
        file_patterns: ["src/**"],
        minimum_approvals: 1,
        reviewer: { id: 42, type: "Team" },
      },
    ];
  });
  const parsed = readSettingsDefinition(validRoot);
  expect(parsed.ruleset.pull_request.required_reviewers).toEqual([
    {
      file_patterns: ["src/**"],
      minimum_approvals: 1,
      reviewer: { id: 42, type: "Team" },
    },
  ]);
});

test("settings definition enforces fork_pr_contributor_approval union and positive retention days", () => {
  const badApproval = writeSettingsRoot("bad-approval-", (raw) => {
    (raw["actions"] as Record<string, unknown>)[
      "fork_pr_contributor_approval"
    ] = "everyone";
  });
  expect(() => readSettingsDefinition(badApproval)).toThrow(
    /actions\.fork_pr_contributor_approval.*Repair:/,
  );

  for (const allowed of [
    "first_time_contributors_new_to_github",
    "first_time_contributors",
    "all_external_contributors",
  ] as const) {
    const okRoot = writeSettingsRoot("ok-approval-", (raw) => {
      (raw["actions"] as Record<string, unknown>)[
        "fork_pr_contributor_approval"
      ] = allowed;
    });
    expect(
      readSettingsDefinition(okRoot).actions.fork_pr_contributor_approval,
    ).toBe(allowed);
  }

  for (const badDays of [0, -5]) {
    const badRetention = writeSettingsRoot("bad-retention-", (raw) => {
      (raw["actions"] as Record<string, unknown>)[
        "artifact_and_log_retention_days"
      ] = badDays;
    });
    expect(() => readSettingsDefinition(badRetention)).toThrow(
      /actions\.artifact_and_log_retention_days must be a positive integer.*Repair:/,
    );
  }

  const minRetention = writeSettingsRoot("ok-retention-", (raw) => {
    (raw["actions"] as Record<string, unknown>)[
      "artifact_and_log_retention_days"
    ] = 1;
  });
  expect(
    readSettingsDefinition(minRetention).actions
      .artifact_and_log_retention_days,
  ).toBe(1);
});

test("live ruleset validation refuses [null] and malformed bypass_actors and required_reviewers", () => {
  const base = loadFixture("template-settings.json").rulesets?.[0];
  expect(base).toBeDefined();
  if (base === undefined) return;

  expect(checkLiveRuleset({ ...base, bypass_actors: [null] })).toContain(
    "ruleset.bypass_actors",
  );
  expect(
    checkLiveRuleset({
      ...base,
      bypass_actors: [{ actor_type: "RepositoryRole" }],
    }),
  ).toContain("ruleset.bypass_actors");
  expect(
    checkLiveRuleset({
      ...base,
      bypass_actors: [
        { actor_type: "RepositoryRole", actor_id: 5, bypass_mode: "always" },
      ],
    }),
  ).toEqual([]);

  const withBadReviewers = structuredClone(base);
  const prRule = (withBadReviewers["rules"] as Record<string, unknown>[]).find(
    (rule) => rule["type"] === "pull_request",
  );
  expect(prRule).toBeDefined();
  if (prRule === undefined) return;
  (prRule["parameters"] as Record<string, unknown>)["required_reviewers"] = [
    null,
  ];
  expect(checkLiveRuleset(withBadReviewers)).toContain(
    "ruleset.rules.pull_request.parameters.required_reviewers",
  );
});

test("readLiveSettings refuses invalid fork_pr_contributor_approval, retention <= 0, and malformed check_runs", async () => {
  const badApproval = loadFixture("template-settings.json");
  badApproval.fork_pr_contributor_approval = { approval_policy: "bogus" };
  const approvalResult = await readLiveSettings(
    createFixtureSeam(badApproval),
    templateSlug,
    templateDefinition,
  );
  expect(approvalResult.ok).toBe(false);
  if (!approvalResult.ok) {
    expect(approvalResult.kind).toBe("unreadable-field");
    expect(approvalResult.message).toContain(
      "actions.fork_pr_contributor_approval",
    );
  }

  const zeroRetention = loadFixture("template-settings.json");
  zeroRetention.artifact_and_log_retention = { days: 0 };
  const retentionResult = await readLiveSettings(
    createFixtureSeam(zeroRetention),
    templateSlug,
    templateDefinition,
  );
  expect(retentionResult.ok).toBe(false);
  if (!retentionResult.ok) {
    expect(retentionResult.kind).toBe("unreadable-field");
    expect(retentionResult.message).toContain(
      "actions.artifact_and_log_retention_days",
    );
  }

  for (const badEntry of [null, {}, { name: 123 }, { name: "   " }]) {
    const badRuns = loadFixture("template-settings.json");
    Reflect.set(badRuns, "check_runs", {
      check_runs: [{ name: "check" }, badEntry],
    });
    const runsResult = await readLiveSettings(
      createFixtureSeam(badRuns),
      templateSlug,
      templateDefinition,
    );
    expect(runsResult.ok).toBe(false);
    if (!runsResult.ok) {
      expect(runsResult.kind).toBe("unreadable-field");
      expect(runsResult.message).toContain("check_runs");
    }
  }
});

test("direct apply refuses unmanaged ruleset rules without --allow-remove-unmanaged-rules and applies when acknowledged", async () => {
  const makeStateWithUnmanagedRule = (): FixtureState => {
    const state = loadFixture("template-settings.json");
    const ruleset = state.rulesets?.[0];
    if (ruleset === undefined) throw new Error("missing ruleset in fixture");
    (ruleset["rules"] as Record<string, unknown>[]).push({
      type: "required_signatures",
    });
    return state;
  };

  const cliState = makeStateWithUnmanagedRule();
  const cliWrites: string[] = [];
  const cliInner = createFixtureSeam(cliState);
  const cliSeam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (method !== "GET") cliWrites.push(`${method} ${endpoint}`);
      return await cliInner.request(method, endpoint, payload);
    },
  };
  const run = buildApplyRunner(cliSeam);

  const refused = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "nathanvale/agent-repo-template",
  ]);
  expect(refused).toMatchObject({
    exitCode: 3,
    envelope: {
      result: {
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_UNMANAGED_RULES",
      },
    },
  });
  expect(refused.kind).toBe("envelope");
  if (refused.kind !== "envelope") return;
  expect(refused.envelope.message).toContain("required_signatures");
  expect(refused.envelope.message).toContain("--allow-remove-unmanaged-rules");
  expect(refused.envelope.message).toContain("Repair:");
  expect(cliWrites).toEqual([]);

  const allowed = await run([
    "repo-settings",
    "apply",
    "--root",
    ROOT,
    "--repo",
    "nathanvale/agent-repo-template",
    "--allow-remove-unmanaged-rules",
  ]);
  expect(allowed).toMatchObject({
    exitCode: 0,
    envelope: {
      result: {
        causeCode: "SUCCESS_COMPLETED",
        transactionState: "completed",
      },
    },
  });
  expect(cliWrites.length).toBeGreaterThan(0);

  const shippedState = makeStateWithUnmanagedRule();
  const shippedWrites: string[] = [];
  const shippedInner = createFixtureSeam(shippedState);
  const shippedSeam: SettingsSeam = {
    request: async (method, endpoint, payload) => {
      if (method !== "GET") shippedWrites.push(`${method} ${endpoint}`);
      return await shippedInner.request(method, endpoint, payload);
    },
  };
  const shippedRefused = await applyRepositorySettings(
    ROOT,
    shippedSeam,
    templateSlug,
    "bun run repo-settings --apply",
  );
  expect(shippedRefused.ok).toBe(false);
  if (!shippedRefused.ok) {
    expect(shippedRefused.kind).toBe("unmanaged-rules");
    expect(shippedRefused.message).toContain("required_signatures");
    expect(shippedRefused.repair).toContain("--allow-remove-unmanaged-rules");
  }
  expect(shippedWrites).toEqual([]);

  const shippedAllowed = await applyRepositorySettings(
    ROOT,
    shippedSeam,
    templateSlug,
    "bun run repo-settings --apply",
    { allowRemoveUnmanagedRules: true },
  );
  expect(shippedAllowed.ok).toBe(true);
  expect(shippedWrites.length).toBeGreaterThan(0);

  const genTemp = folder("gen-unmanaged-");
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
  // SAFETY: generated repo-settings.ts exports runRepositorySettings with this signature.
  const generatedScript = (await import(
    pathToFileURL(join(genTemp, "scripts", "repo-settings.ts")).href
  )) as {
    readonly runRepositorySettings: (
      args?: readonly string[],
      seamOverride?: SettingsSeam,
      writeStderr?: (text: string) => void,
    ) => Promise<number>;
  };
  const cliGenState = makeStateWithUnmanagedRule();
  let stderr = "";
  const refusedCode = await generatedScript.runRepositorySettings(
    ["--apply", "--repo", "nathanvale/agent-repo-template", "--root", ROOT],
    createFixtureSeam(cliGenState),
    (chunk) => {
      stderr += chunk;
    },
  );
  expect(refusedCode, stderr).toBe(3);
  expect(stderr).toContain("required_signatures");
  expect(stderr).toContain("--allow-remove-unmanaged-rules");
  expect(stderr).toContain("Repair:");

  const allowedCode = await generatedScript.runRepositorySettings(
    [
      "--apply",
      "--repo",
      "nathanvale/agent-repo-template",
      "--root",
      ROOT,
      "--allow-remove-unmanaged-rules",
    ],
    createFixtureSeam(cliGenState),
  );
  expect(allowedCode).toBe(0);
});
