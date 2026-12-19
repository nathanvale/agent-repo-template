import { expect, test } from "bun:test";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import {
  repoSettingsApplyCommand,
  repoSettingsCommand,
} from "../../../src/repository-settings/command.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-fixture-seam.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  githubDefault,
  matchingState,
  seeded,
} from "../../support/label-fixtures.ts";
import { REPOSITORY_SETTINGS_FILES } from "../../support/recipe-copies.ts";

const folder = ownedFolders();

test("the generated repo-settings --plan prints each label change and names the labels it keeps", () => {
  const tempRepo = folder("generated-repo-settings-labels-");
  const scriptsDir = join(tempRepo, "scripts");
  const libDir = join(scriptsDir, "repository-settings");
  mkdirSync(libDir, { recursive: true });
  for (const file of ["repo-settings.ts", "refusal-entry.ts"])
    cpSync(
      join(ROOT, "generated-repository", "scripts", file),
      join(scriptsDir, file),
    );
  for (const file of REPOSITORY_SETTINGS_FILES)
    cpSync(join(ROOT, "src", "repository-settings", file), join(libDir, file));
  const fixture = join(tempRepo, "fixture.json");
  const handMade = seeded.map((label) =>
    label.name === "wontfix" ? { ...label, color: "000000" } : label,
  );
  writeFileSync(
    fixture,
    JSON.stringify(matchingState([githubDefault, ...handMade.slice(0, 5)])),
  );
  const run = (extra: readonly string[], mode = "--plan") =>
    Bun.spawnSync(
      [
        process.execPath,
        join(scriptsDir, "repo-settings.ts"),
        mode,
        "--root",
        ROOT,
        "--repo",
        "nathanvale/agent-content-studio",
        "--fixtures",
        fixture,
        ...extra,
      ],
      { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
    );

  const kept = run([]);
  const keptOut = kept.stdout.toString();
  expect(kept.exitCode, `${kept.stderr.toString()}${keptOut}`).toBe(1);
  const labelLines = keptOut
    .split("\n")
    .filter((line) => line.startsWith("labels."));
  expect(labelLines).toEqual([
    'labels.wontfix: {"name":"wontfix","color":"000000","description":"Closed without action"} -> {"name":"wontfix","color":"ffffff","description":"Closed without action"}',
    ...seeded
      .slice(5)
      .map((label) => `labels.${label.name}: null -> ${JSON.stringify(label)}`),
  ]);
  expect(keptOut).toContain(
    "Unmanaged labels kept: documentation. Pass --allow-remove-unmanaged-labels to remove them.\n",
  );

  const removing = run(["--allow-remove-unmanaged-labels"]);
  const removingOut = removing.stdout.toString();
  expect(removingOut).toContain(
    'labels.documentation: {"name":"documentation","color":"0075ca","description":"Improvements or additions to documentation"} -> null\n',
  );
  expect(removingOut).not.toContain("Unmanaged labels kept");

  const state = matchingState([githubDefault, ...seeded]);
  state.repository["permissions"] = { admin: false, push: true, pull: true };
  writeFileSync(fixture, JSON.stringify(state));
  const refused = run(["--allow-remove-unmanaged-labels"], "--apply");
  expect(refused.stderr.toString()).toContain(
    `then rerun bun run repo-settings --apply --repo nathanvale/agent-content-studio --root ${ROOT} --fixtures ${fixture} --allow-remove-unmanaged-labels.`,
  );
});

function templateCommand(state: FixtureState) {
  const stateRoot = join(folder("repo-settings-labels-state-"), "state");
  const stateHome = stateAddon({ root: stateRoot, report: pendingIdentity });
  const seam = createFixtureSeam(state);
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [
      pendingCommand(stateHome, stateRoot),
      repoSettingsCommand(seam),
      repoSettingsApplyCommand(stateHome, seam),
    ] as const,
    causes: cliCauses,
    state: stateHome.descriptor,
    installedAddons: ["state"],
  });
  const run = runInProcess(contract, {
    emergencyRecord: stateHome.emergencyRecord,
  });
  const target = [
    "--root",
    ROOT,
    "--repo",
    "nathanvale/agent-content-studio",
  ] as const;
  return {
    plan: (extra: readonly string[] = []) =>
      run(["repo-settings", ...target, ...extra]),
    apply: (extra: readonly string[] = []) =>
      run(["repo-settings", "apply", ...target, ...extra]),
  };
}

test("the template's repo-settings names the labels it keeps, and its apply removes one only behind --allow-remove-unmanaged-labels", async () => {
  const state = matchingState([...seeded, githubDefault]);
  const cli = templateCommand(state);

  expect(await cli.plan()).toMatchObject({
    exitCode: 0,
    envelope: {
      message:
        "No settings differences on nathanvale/agent-content-studio. Unmanaged labels kept: documentation. Pass --allow-remove-unmanaged-labels to remove them. Manual checklist: Copilot coding agent firewall: Settings -> Copilot -> Internet access (keep enabled with recommended allowlist). Copilot coding agent MCP servers: Settings -> Copilot -> MCP servers (configure explicit tools arrays with read-only tools).",
      result: {
        causeCode: "SUCCESS_UNCHANGED",
        data: { unmanagedLabels: ["documentation"], differences: [] },
      },
    },
  });
  expect(await cli.apply()).toMatchObject({
    envelope: { result: { data: { applied: 0 } } },
  });
  expect(state.labels).toContainEqual(githubDefault);

  const removalPlan = await cli.plan(["--allow-remove-unmanaged-labels"]);
  expect(removalPlan).toMatchObject({
    envelope: {
      result: {
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_DRIFT",
        data: { unmanagedLabels: [] },
      },
    },
  });
  expect(JSON.stringify(removalPlan)).toContain(
    `Repair: run bun run repo-settings apply --repo nathanvale/agent-content-studio --root ${ROOT} --allow-remove-unmanaged-labels with the owner's approval.`,
  );
  expect(await cli.apply(["--allow-remove-unmanaged-labels"])).toMatchObject({
    exitCode: 0,
    envelope: {
      result: { causeCode: "SUCCESS_COMPLETED", data: { applied: 1 } },
    },
  });
  expect(state.labels).toEqual([...seeded]);
});

test("the template's repo-settings apply reads back a label removal and refuses when the label is still there", async () => {
  const state = matchingState([...seeded, githubDefault]);
  state.ignore_writes = true;
  const outcome = await templateCommand(state).apply([
    "--allow-remove-unmanaged-labels",
  ]);
  expect(outcome).toMatchObject({
    envelope: {
      message: `Settings read-back after apply still found 1 difference(s): labels.documentation: {"name":"documentation","color":"0075ca","description":"Improvements or additions to documentation"} -> null. Repair: inspect the repository settings on GitHub to see why the write did not stick, then rerun bun run repo-settings --plan --repo nathanvale/agent-content-studio --root ${ROOT}.`,
    },
  });
});

test("the template's apply Repair keeps --allow-remove-unmanaged-labels when it refuses", async () => {
  const state = matchingState([...seeded, githubDefault]);
  state.repository["permissions"] = { admin: false, push: true, pull: true };
  const refused = await templateCommand(state).apply([
    "--allow-remove-unmanaged-labels",
  ]);
  expect(JSON.stringify(refused)).toContain(
    `then rerun bun run repo-settings apply --repo nathanvale/agent-content-studio --root ${ROOT} --allow-remove-unmanaged-labels.`,
  );
});
