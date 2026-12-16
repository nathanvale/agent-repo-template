import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  applyNoCheckJsonArgs,
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateLintChange,
  commitTemplateUpgradeChanges,
  invokeTemplateUpgradeMain,
  noInstallUpgradeEnv,
  writeScriptedBun,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

function branchChangesetFiles(repo: string, branch: string): string[] {
  return gitOutput(repo, "ls-tree", "-r", "--name-only", branch, ".changeset")
    .split("\n")
    .filter(
      (path) =>
        path.startsWith(".changeset/") &&
        path.endsWith(".md") &&
        path !== ".changeset/README.md",
    );
}

test(
  "writes a patch changeset on covered upgrade changes so check:changesets passes",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateUpgradeChanges(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const target7 = targetCommit.slice(0, 7);
    const branch = `template-upgrade/${base7}-${target7}`;
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "changeset-covered-app",
    );
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");

    const env = noInstallUpgradeEnv(folder);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const applyRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repo, targetCommit),
      { templateRoot: templateClone, env },
    );
    expect(applyRun.stderr).toBe("");
    expect(applyRun.exitCode, `${applyRun.stderr}${applyRun.stdout}`).toBe(0);
    expect(JSON.parse(applyRun.stdout)).toMatchObject({
      status: "applied",
      branch,
    });

    const expectedPath = `.changeset/template-upgrade-${target7}.md`;
    expect(branchChangesetFiles(repo, branch)).toEqual([expectedPath]);
    const content = gitOutput(repo, "show", `${branch}:${expectedPath}`);
    expect(content).toContain('"changeset-covered-app": patch');
    expect(content).toContain(`Upgraded template ${base7} to ${target7}`);

    git(repo, "checkout", "--quiet", branch);
    const checkRun = await spawnBounded(
      [process.execPath, "run", "check:changesets"],
      { cwd: repo, env, processGroup: true },
    );
    expect(checkRun.exit).toBe(0);
  },
  processWatchdog(4),
);

test(
  "writes no changeset when an upgrade changes only uncovered paths",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateLintChange(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const target7 = targetCommit.slice(0, 7);
    const branch = `template-upgrade/${base7}-${target7}`;
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "changeset-uncovered-app",
    );

    const env = noInstallUpgradeEnv(folder);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const applyRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repo, targetCommit),
      { templateRoot: templateClone, env },
    );
    expect(applyRun.exitCode, `${applyRun.stderr}${applyRun.stdout}`).toBe(0);
    expect(JSON.parse(applyRun.stdout)).toMatchObject({
      status: "applied",
      branch,
    });
    expect(branchChangesetFiles(repo, branch)).toEqual([]);
  },
  processWatchdog(4),
);

test(
  "leaves exactly one changeset when upgrade apply is rerun on the same target",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateUpgradeChanges(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const target7 = targetCommit.slice(0, 7);
    const branch = `template-upgrade/${base7}-${target7}`;
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "changeset-rerun-app",
    );

    const env = noInstallUpgradeEnv(folder);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const args = applyNoCheckJsonArgs(repo, targetCommit);

    const firstRun = await invokeTemplateUpgradeMain(stdout, stderr, args, {
      templateRoot: templateClone,
      env,
    });
    expect(firstRun.exitCode, `${firstRun.stderr}${firstRun.stdout}`).toBe(0);
    expect(JSON.parse(firstRun.stdout)).toMatchObject({
      status: "applied",
      branch,
    });

    const secondRun = await invokeTemplateUpgradeMain(stdout, stderr, args, {
      templateRoot: templateClone,
      env,
    });
    expect(secondRun.exitCode, `${secondRun.stderr}${secondRun.stdout}`).toBe(
      0,
    );
    expect(JSON.parse(secondRun.stdout)).toMatchObject({
      status: "already-done",
      branch,
    });
    expect(branchChangesetFiles(repo, branch)).toEqual([
      `.changeset/template-upgrade-${target7}.md`,
    ]);
  },
  processWatchdog(4),
);

test(
  "keeps an existing changeset added since base and writes no second one",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateUpgradeChanges(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const target7 = targetCommit.slice(0, 7);
    const branch = `template-upgrade/${base7}-${target7}`;
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "changeset-existing-app",
    );
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(repo, "checkout", "--quiet", "-b", "feat/existing-changeset");
    commitIn(repo, "add existing changeset", {
      ".changeset/existing-work.md":
        '---\n"changeset-existing-app": minor\n---\n\nExisting branch change.\n',
    });

    const env = noInstallUpgradeEnv(folder);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const applyRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repo, targetCommit),
      { templateRoot: templateClone, env },
    );
    expect(applyRun.exitCode, `${applyRun.stderr}${applyRun.stdout}`).toBe(0);
    expect(JSON.parse(applyRun.stdout)).toMatchObject({
      status: "applied",
      branch,
    });
    expect(branchChangesetFiles(repo, branch)).toEqual([
      ".changeset/existing-work.md",
    ]);
  },
  processWatchdog(4),
);

test(
  "does not let an empty changeset already on the branch suppress the upgrade changeset",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateUpgradeChanges(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const target7 = targetCommit.slice(0, 7);
    const branch = `template-upgrade/${base7}-${target7}`;
    const expectedPath = `.changeset/template-upgrade-${target7}.md`;
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "changeset-empty-app",
    );
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(repo, "checkout", "--quiet", "-b", "feat/empty-changeset");
    commitIn(repo, "add empty changeset", {
      ".changeset/empty-note.md": "---\n---\n\nNo release bump.\n",
    });

    const env = noInstallUpgradeEnv(folder);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const planRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(planRun.exitCode, `${planRun.stderr}${planRun.stdout}`).toBe(0);
    expect(planRun.stdout).toContain(
      `Changeset: ${expectedPath} (patch, Upgraded template ${base7} to ${target7})`,
    );

    const applyRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repo, targetCommit),
      { templateRoot: templateClone, env },
    );
    expect(applyRun.exitCode, `${applyRun.stderr}${applyRun.stdout}`).toBe(0);
    expect(JSON.parse(applyRun.stdout)).toMatchObject({
      status: "applied",
      branch,
    });
    expect(branchChangesetFiles(repo, branch)).toEqual([
      ".changeset/empty-note.md",
      expectedPath,
    ]);
    const content = gitOutput(repo, "show", `${branch}:${expectedPath}`);
    expect(content).toContain('"changeset-empty-app": patch');
    expect(content).toContain(`Upgraded template ${base7} to ${target7}`);
  },
  processWatchdog(4),
);

test(
  "upgrade plan prints the Changeset line when apply would write one and omits it otherwise",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const coveredTarget = commitTemplateUpgradeChanges(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const covered7 = coveredTarget.slice(0, 7);

    const coveredRepo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "plan-covered-app",
    );
    const env = noInstallUpgradeEnv(folder);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const coveredPlan = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", coveredRepo, "--to", coveredTarget],
      { templateRoot: templateClone, env },
    );
    expect(
      coveredPlan.exitCode,
      `${coveredPlan.stderr}${coveredPlan.stdout}`,
    ).toBe(0);
    expect(coveredPlan.stdout).toContain(
      `Changeset: .changeset/template-upgrade-${covered7}.md (patch, Upgraded template ${base7} to ${covered7})`,
    );

    const uncoveredTemplate = cloneTemplateAtHead(folder);
    const uncoveredTarget = commitTemplateLintChange(
      uncoveredTemplate.templateClone,
    );
    const uncoveredRepo = await bootstrapGeneratedRepository(
      folder,
      uncoveredTemplate.templateClone,
      uncoveredTemplate.baseCommit,
      "plan-uncovered-app",
    );
    const uncoveredPlan = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", uncoveredRepo, "--to", uncoveredTarget],
      { templateRoot: uncoveredTemplate.templateClone, env },
    );
    expect(
      uncoveredPlan.exitCode,
      `${uncoveredPlan.stderr}${uncoveredPlan.stdout}`,
    ).toBe(0);
    expect(uncoveredPlan.stdout).not.toContain("Changeset:");

    git(coveredRepo, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(coveredRepo, "checkout", "--quiet", "-b", "feat/already-has-changeset");
    commitIn(coveredRepo, "add branch changeset", {
      ".changeset/branch-note.md":
        '---\n"plan-covered-app": minor\n---\n\nAlready documented.\n',
    });
    const existingPlan = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", coveredRepo, "--to", coveredTarget],
      { templateRoot: templateClone, env },
    );
    expect(
      existingPlan.exitCode,
      `${existingPlan.stderr}${existingPlan.stdout}`,
    ).toBe(0);
    expect(existingPlan.stdout).not.toContain("Changeset:");
  },
  processWatchdog(4),
);

test(
  "apply --no-check writes the upgrade changeset when the changeset CLI cannot run",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateUpgradeChanges(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const target7 = targetCommit.slice(0, 7);
    const branch = `template-upgrade/${base7}-${target7}`;
    const expectedPath = `.changeset/template-upgrade-${target7}.md`;
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "changeset-no-modules-app",
    );
    const bun = writeScriptedBun(
      folder,
      "changeset-no-modules-bun-",
      `#!/bin/sh
echo "$*" >> __LEDGER__
if [ "$1" = "install" ]; then exit 0; fi
case " $* " in
  *" changeset "*) echo 'error: Script not found "changeset"' >&2; exit 1 ;;
esac
exec ${JSON.stringify(process.execPath)} "$@"
`,
    );
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const applyRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repo, targetCommit),
      { templateRoot: templateClone, env: bun.env },
    );

    expect(applyRun.stderr).toBe("");
    expect(applyRun.exitCode, `${applyRun.stderr}${applyRun.stdout}`).toBe(0);
    expect(JSON.parse(applyRun.stdout)).toMatchObject({
      status: "applied",
      branch,
    });
    expect(branchChangesetFiles(repo, branch)).toEqual([expectedPath]);
    expect(gitOutput(repo, "show", `${branch}:${expectedPath}`)).toBe(
      `---\n"changeset-no-modules-app": patch\n---\n\nUpgraded template ${base7} to ${target7}\n`,
    );
    const ledger = existsSync(bun.ledger)
      ? readFileSync(bun.ledger, "utf8")
      : "";
    expect(ledger).not.toContain("changeset");
  },
  processWatchdog(4),
);

test(
  "matches custom changedFilePatterns from .changeset/config.json",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateLintChange(templateClone);
    const base7 = baseCommit.slice(0, 7);
    const target7 = targetCommit.slice(0, 7);
    const branch = `template-upgrade/${base7}-${target7}`;
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "changeset-pattern-app",
    );
    const configPath = join(repo, ".changeset/config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<
      string,
      unknown
    >;
    writeFileSync(
      configPath,
      `${JSON.stringify({ ...config, changedFilePatterns: ["src/**", "package.json", "config/**"] }, null, 2)}\n`,
    );
    git(repo, "add", "--", ".changeset/config.json");
    git(
      repo,
      "commit",
      "--quiet",
      "-m",
      "add config/** to changedFilePatterns",
    );

    const env = noInstallUpgradeEnv(folder);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const planRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(planRun.exitCode, `${planRun.stderr}${planRun.stdout}`).toBe(0);
    expect(planRun.stdout).toContain(
      `Changeset: .changeset/template-upgrade-${target7}.md (patch, Upgraded template ${base7} to ${target7})`,
    );

    const applyRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repo, targetCommit),
      { templateRoot: templateClone, env },
    );
    expect(applyRun.exitCode, `${applyRun.stderr}${applyRun.stdout}`).toBe(0);
    expect(branchChangesetFiles(repo, branch)).toEqual([
      `.changeset/template-upgrade-${target7}.md`,
    ]);
  },
  processWatchdog(4),
);
