import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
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
  planRepositorySettings,
  readRuleSuites,
} from "../../../src/repository-settings/settings-apply.ts";
import { formatRepairCommand } from "../../../src/repository-settings/settings-refusal.ts";
import { workflowChecks } from "../../support/workflow-checks.ts";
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

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
}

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
        { name: "in-process-functions" },
        { name: "upgrade-gate" },
      ],
    },
  };
  const seam = createFixtureSeam(state);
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
  const stateRoot = join(stateDir, "state");
  const state = stateAddon({
    root: stateRoot,
    report: pendingIdentity,
  });

  const fixtureState = loadFixture("settings-drift.json");
  const seam = createFixtureSeam(fixtureState);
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
  cpSync(
    join(ROOT, "generated-repository", "scripts", "refusal-entry.ts"),
    join(scriptsDir, "refusal-entry.ts"),
  );
  for (const file of REPOSITORY_SETTINGS_FILES) {
    cpSync(join(ROOT, "src", "repository-settings", file), join(libDir, file));
  }
  const scriptPath = join(scriptsDir, "repo-settings.ts");

  const conflicting = Bun.spawnSync(
    [process.execPath, scriptPath, "--plan", "--apply"],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(
    conflicting.exitCode,
    `${conflicting.stderr.toString()}${conflicting.stdout.toString()}`,
  ).toBe(2);
  expect(conflicting.stderr.toString()).toContain("Conflicting mode flags");
  expect(conflicting.stderr.toString()).toContain("Repair:");

  const missingFixtures = Bun.spawnSync(
    [process.execPath, scriptPath, "--plan", "--fixtures"],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(
    missingFixtures.exitCode,
    `${missingFixtures.stderr.toString()}${missingFixtures.stdout.toString()}`,
  ).toBe(2);
  expect(missingFixtures.stderr.toString()).toContain(
    "Missing value for --fixtures",
  );
  expect(missingFixtures.stderr.toString()).toContain("Repair:");

  const missingRepoBeforeFlag = Bun.spawnSync(
    [process.execPath, scriptPath, "--repo", "--plan"],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(
    missingRepoBeforeFlag.exitCode,
    `${missingRepoBeforeFlag.stderr.toString()}${missingRepoBeforeFlag.stdout.toString()}`,
  ).toBe(2);
  expect(missingRepoBeforeFlag.stderr.toString()).toContain(
    "Missing value for --repo",
  );
});

test("repo-settings apply JSON next carries target repo and root bindings and repairAction omits untargeted apply command", () => {
  const refusalFixture = join(fixturesDir, "apply-refusal.json");
  const proc = Bun.spawnSync(
    [
      process.execPath,
      join(ROOT, "src", "cli.ts"),
      "repo-settings",
      "apply",
      "--repo",
      "owner/name",
      "--root",
      ROOT,
      "--fixtures",
      refusalFixture,
      "--json",
    ],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  expect(
    proc.exitCode,
    `${proc.stderr.toString()}${proc.stdout.toString()}`,
  ).toBe(3);
  const envelope = JSON.parse(proc.stdout.toString()) as {
    readonly message: string;
    readonly result: {
      readonly causeCode: string;
      readonly repairAction: string;
      readonly next: {
        readonly kind: string;
        readonly command?: string;
        readonly args?: readonly string[];
        readonly text?: string;
      };
      readonly bindings?: Record<string, string>;
    };
  };
  expect(envelope.result.causeCode).toBe(
    "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
  );
  expect(envelope.result.next).toEqual({
    kind: "command",
    command: "bun-typescript-template.repo-settings.apply",
    args: ["--repo", "owner/name", "--root", ROOT],
  });
  expect(envelope.result.bindings).toEqual({
    repo: "owner/name",
    root: ROOT,
  });
  expect(envelope.result.repairAction).not.toContain(
    "bun run repo-settings apply.",
  );
});

test("formatRepairCommand quotes shell-unsafe flag values so sh -c delivers them whole", () => {
  const trickyPath = join(
    folder("repo-settings-shell-"),
    "o'brien #1",
    "fixtures.json",
  );
  const repair = formatRepairCommand("bun run repo-settings apply", {
    repo: "owner/name",
    root: "#root",
    fixtures: trickyPath,
  });

  const shellProbe = Bun.spawnSync(
    [
      "sh",
      "-c",
      `set -- ${repair}; while [ "$#" -gt 0 ]; do if [ "$1" = "--fixtures" ]; then printf '%s' "$2"; exit 0; fi; shift; done; exit 1`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  expect(
    shellProbe.exitCode,
    `${shellProbe.stderr.toString()}${shellProbe.stdout.toString()}`,
  ).toBe(0);
  expect(shellProbe.stdout.toString()).toBe(trickyPath);

  const unsafeValues = [
    "#leading",
    "~home",
    "a#b",
    "a=b",
    "a^b",
    "a$b",
    "a*b",
    "a?b",
    "a;b",
    "a&b",
    "a|b",
    "a<b",
    "a>b",
    "a(b)",
    "a`b`",
    "a\tb",
    "o'brien #1",
    "",
  ];
  for (const value of unsafeValues) {
    const cmd = formatRepairCommand("bun run repo-settings apply", {
      fixtures: value,
    });
    const probe = Bun.spawnSync(
      [
        "sh",
        "-c",
        `set -- ${cmd}; while [ "$#" -gt 0 ]; do if [ "$1" = "--fixtures" ]; then printf '%s' "$2"; exit 0; fi; shift; done; exit 1`,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(
      probe.exitCode,
      `${probe.stderr.toString()}${probe.stdout.toString()}`,
    ).toBe(0);
    expect(probe.stdout.toString()).toBe(value);
  }
});
