import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog, runOutput } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  applyNoCheckJsonArgs,
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

const beforeClaudeFile = "62eb8234e7e58e8735318be21306dcbf933ce7f0";
const changedFiles = [
  "src/shared/recipe.ts",
  "src/bootstrap/agents-file.ts",
  "src/bootstrap/bootstrap.ts",
];

type PlanRow = { path: string; ownerLabel: string; outcome: string };

function templateBeforeAndAfter() {
  const { templateClone } = cloneTemplateAtHead(folder);
  const after = git(templateClone, "rev-parse", "HEAD");
  for (const path of changedFiles)
    writeFileSync(
      join(templateClone, path),
      `${git(templateClone, "show", `${beforeClaudeFile}:${path}`)}\n`,
    );
  git(templateClone, "add", "--", ...changedFiles);
  git(templateClone, "commit", "--quiet", "-m", "template before CLAUDE.md");
  const baseCommit = git(templateClone, "rev-parse", "HEAD");
  git(templateClone, "checkout", "--quiet", after, "--", ...changedFiles);
  git(templateClone, "commit", "--quiet", "-m", "template with CLAUDE.md");
  return {
    templateClone,
    baseCommit,
    targetCommit: git(templateClone, "rev-parse", "HEAD"),
  };
}

async function generatedBefore() {
  const { templateClone, baseCommit, targetCommit } = templateBeforeAndAfter();
  const repo = await bootstrapGeneratedRepository(
    folder,
    templateClone,
    baseCommit,
    "demo-app",
  );
  return { templateClone, baseCommit, targetCommit, repo };
}

test(
  "a repository generated before CLAUDE.md takes it on upgrade apply",
  async () => {
    const { templateClone, baseCommit, targetCommit, repo } =
      await generatedBefore();
    expect(
      git(repo, "ls-files", "--", "CLAUDE.md", "AGENTS.md").split("\n"),
    ).toEqual(["AGENTS.md"]);
    const applied = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      applyNoCheckJsonArgs(repo, targetCommit),
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect(applied.exitCode, runOutput(applied)).toBe(0);
    const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
    expect(git(repo, "show", `${branch}:CLAUDE.md`)).toBe("@AGENTS.md");
  },
  processWatchdog(4),
);

test(
  "a repository that added its own CLAUDE.md gets a conflict-add row for it in the upgrade plan",
  async () => {
    const { templateClone, targetCommit, repo } = await generatedBefore();
    commitIn(repo, "own Claude Code notes", {
      "CLAUDE.md": "@AGENTS.md\n\nOwn notes.\n",
    });
    const planned = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      ["plan", "--repository", repo, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect(planned.exitCode, runOutput(planned)).toBe(0);
    const rows = (JSON.parse(planned.stdout) as { rows: PlanRow[] }).rows;
    expect(rows.find((row) => row.path === "CLAUDE.md")).toEqual({
      path: "CLAUDE.md",
      ownerLabel: "template",
      outcome: "conflict-add",
    });
  },
  processWatchdog(4),
);
