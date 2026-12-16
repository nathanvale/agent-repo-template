import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  agentSkillsBlockName,
  checkRoutesBlockName,
  namingRoutesBlockName,
  pullRequestsBlockName,
} from "../../../scripts/check-standards-block.ts";
import { endMarker, startBlockMarker } from "../../../scripts/marked-block.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const agentsFile = "AGENTS.md";
const folder = ownedFolders();

const block = (name: string, body: string) =>
  `${startBlockMarker(name)}\n${body}\n${endMarker(name)}`;
const checkRoutes = (body: string) => block(checkRoutesBlockName, body);
const namingRoutes = (body: string) => block(namingRoutesBlockName, body);
const agentSkills = block(agentSkillsBlockName, "## Agent skills");
const pullRequests = block(pullRequestsBlockName, "## Pull requests");

const templateHead = "# Repository commands\n\nCheck command: bun run check";
const oldFile = `${templateHead}\n\n${checkRoutes("- route v1")}\n\n${namingRoutes("- name v1")}\n`;
const newFile = `${templateHead} (it runs the branch gates)\n\n${checkRoutes("- route v2")}\n\n${namingRoutes("- name v2")}\n`;

async function upgraded(
  ours: string,
  next: string = newFile,
  old: string = oldFile,
) {
  const oldDir = folder("agents-old-");
  const newDir = folder("agents-new-");
  const oursDir = folder("agents-ours-");
  write(oldDir, agentsFile, old);
  write(newDir, agentsFile, next);
  write(oursDir, agentsFile, ours);
  const rows = await mergeTemplateUpgradeTrees(
    { oldFolder: oldDir, newFolder: newDir, targetFolder: oursDir },
    { kind: "one-package" },
  );
  const row = rows.find(({ path }) => path === agentsFile);
  return {
    outcome: row?.outcome,
    reason: row?.reason,
    text: readFileSync(join(oursDir, agentsFile), "utf8"),
  };
}

test("a repository line outside the blocks survives byte for byte while both blocks take the template's text", async () => {
  const ours = `${templateHead}\n\nOwn rule: run bun run seed first.\r\n\n${checkRoutes("- route v1")}\n\nOwn rule between blocks.\n\n${namingRoutes("- name v1")}\n\nOwn closing rule.\n`;
  expect(await upgraded(ours)).toEqual({
    outcome: "merge",
    reason: undefined,
    text: `${templateHead}\n\nOwn rule: run bun run seed first.\r\n\n${checkRoutes("- route v2")}\n\nOwn rule between blocks.\n\n${namingRoutes("- name v2")}\n\nOwn closing rule.\n`,
  });
});

test("a hand edit inside a block is replaced with the template's text, and the notice names that block", async () => {
  const ours = `${templateHead}\n\n${checkRoutes("- route v1\n- my own route")}\n\n${namingRoutes("- name v1")}\n`;
  expect(await upgraded(ours)).toEqual({
    outcome: "merge",
    reason: `replaced a hand edit inside the ${checkRoutesBlockName} block with the template's text; keep repository lines outside the block`,
    text: `${templateHead}\n\n${checkRoutes("- route v2")}\n\n${namingRoutes("- name v2")}\n`,
  });
});

test("a missing block is added after the repository's lines, and the notice names it", async () => {
  const ours = `${templateHead}\n\n${checkRoutes("- route v1")}\n\nOwn rule.\n`;
  expect(await upgraded(ours)).toEqual({
    outcome: "merge",
    reason: `added the missing ${namingRoutesBlockName} block after the repository's lines; delete any repository text it repeats`,
    text: `${templateHead}\n\n${checkRoutes("- route v2")}\n\nOwn rule.\n\n${namingRoutes("- name v2")}\n`,
  });
});

test("an untouched AGENTS.md takes the new blocks and keeps every line outside them, though the template changed one", async () => {
  const result = await upgraded(oldFile);
  expect(newFile).not.toStartWith(`${templateHead}\n`);
  expect(result).toEqual({
    outcome: "take",
    reason: undefined,
    text: `${templateHead}\n\n${checkRoutes("- route v2")}\n\n${namingRoutes("- name v2")}\n`,
  });
});

test("an AGENTS.md without the Agent skills and Pull requests blocks gets both after the repository's lines, and the notice names each", async () => {
  const ours = `${templateHead}\n\n${checkRoutes("- route v1")}\n\n${namingRoutes("- name v1")}\n\nOwn rule.\n`;
  const next = `${newFile}\n${agentSkills}\n\n${pullRequests}\n`;
  expect(await upgraded(ours, next)).toEqual({
    outcome: "merge",
    reason: `added the missing ${agentSkillsBlockName} block after the repository's lines; delete any repository text it repeats; added the missing ${pullRequestsBlockName} block after the repository's lines; delete any repository text it repeats`,
    text: `${templateHead}\n\n${checkRoutes("- route v2")}\n\n${namingRoutes("- name v2")}\n\nOwn rule.\n\n${agentSkills}\n\n${pullRequests}\n`,
  });
});

test("blocks that already match leave the file already applied and unwritten, whatever lies outside them", async () => {
  const ours = `# Mine\n\n${checkRoutes("- route v2")}\n\n${namingRoutes("- name v2")}\n`;
  expect(await upgraded(ours)).toEqual({
    outcome: "already-applied",
    reason: undefined,
    text: ours,
  });
});

test("an AGENTS.md the template did not change stays untouched, repository lines and all", async () => {
  const ours = `${oldFile}\nOwn rule.\n`;
  expect(await upgraded(ours, oldFile)).toEqual({
    outcome: "untouched",
    reason: undefined,
    text: ours,
  });
});

test("an AGENTS.md whose block marker cannot be read is a conflict naming the file and the marker, and its repository lines stay as they were", async () => {
  const ours = `${templateHead}\n\nOwn rule.\n\n${startBlockMarker(checkRoutesBlockName)}\n- route v1\n\n${namingRoutes("- name v1")}\n`;
  const result = await upgraded(ours);
  expect(result.outcome).toBe("conflict");
  expect(result.text).toBe(ours);
  expect(result.reason).toContain(
    `AGENTS.md: The ${checkRoutesBlockName} block needs exactly one whole line ${startBlockMarker(checkRoutesBlockName)} and one whole line ${endMarker(checkRoutesBlockName)}`,
  );
  expect(result.reason).toContain(
    `Repair: in AGENTS.md, keep one ${startBlockMarker(checkRoutesBlockName)} line and one ${endMarker(checkRoutesBlockName)} line after it`,
  );
});

const stamp = `Template source: ${"a".repeat(40)}\n`;
const ownerLine = "Build portable skill CLIs: bun run build:skills\n";

test("an AGENTS.md from before the blocks drops the retired Template source line and keeps the owner line written after it, without conflict", async () => {
  const old = `# Repository commands\n${stamp}\nCheck command: bun run check\n`;
  expect(
    await upgraded(
      `# Repository commands\n${stamp}${ownerLine}\nCheck command: bun run check\n`,
      "# Repository commands\n\nCheck command: bun run check\n",
      old,
    ),
  ).toEqual({
    outcome: "merge",
    reason: undefined,
    text: `# Repository commands\n${ownerLine}\nCheck command: bun run check\n`,
  });
});

test("an AGENTS.md with blocks drops the retired Template source line and keeps the owner line written after it", async () => {
  const old = `${templateHead}\n${stamp}\n${checkRoutes("- route v1")}\n\n${namingRoutes("- name v1")}\n`;
  expect(
    await upgraded(
      `${templateHead}\n${stamp}${ownerLine}\n${checkRoutes("- route v1")}\n\n${namingRoutes("- name v1")}\n`,
      newFile,
      old,
    ),
  ).toEqual({
    outcome: "merge",
    reason: undefined,
    text: `${templateHead}\n${ownerLine}\n${checkRoutes("- route v2")}\n\n${namingRoutes("- name v2")}\n`,
  });
});
