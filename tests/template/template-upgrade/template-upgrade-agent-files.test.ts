import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { endMarker, startBlockMarker } from "../../../scripts/marked-block.ts";
import {
  agentDocBlocks,
  glossaryBlock,
} from "../../../scripts/check-standards-block.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();

const block = (name: string, body: string) =>
  `${startBlockMarker(name)}\n${body}\n${endMarker(name)}`;

async function upgraded(files: {
  readonly path: string;
  readonly old?: string;
  readonly next: string;
  readonly ours?: string;
}) {
  const oldDir = folder("agent-files-old-");
  const newDir = folder("agent-files-new-");
  const oursDir = folder("agent-files-ours-");
  if (files.old !== undefined) write(oldDir, files.path, files.old);
  write(newDir, files.path, files.next);
  if (files.ours !== undefined) write(oursDir, files.path, files.ours);
  const rows = await mergeTemplateUpgradeTrees(
    { oldFolder: oldDir, newFolder: newDir, targetFolder: oursDir },
    { kind: "one-package" },
  );
  const row = rows.find(({ path }) => path === files.path);
  return {
    outcome: row?.outcome,
    reason: row?.reason,
    text: readFileSync(join(oursDir, files.path), "utf8"),
  };
}

const docBlocks = agentDocBlocks.map(({ file, block }) => [file, block]);

test("every agent doc holds one recorded block", () => {
  expect(docBlocks).toEqual([
    ["docs/agents/issue-tracker.md", "agent-repo-template-issue-tracker"],
    ["docs/agents/support-tracker.md", "agent-repo-template-support-tracker"],
    ["docs/agents/triage-labels.md", "agent-repo-template-triage-labels"],
    ["docs/agents/domain.md", "agent-repo-template-domain-docs"],
    ["docs/agents/pull-requests.md", "agent-repo-template-pull-request-rules"],
  ]);
});

test.each(docBlocks)(
  "an upgrade adds %s to a repository that has none",
  async (path, name) => {
    const next = `# Doc\n\nRepository facts.\n\n${block(name, "- rule v2")}\n`;
    expect(await upgraded({ path, next })).toEqual({
      outcome: "take",
      reason: undefined,
      text: next,
    });
  },
);

test.each(docBlocks)(
  "an upgrade adds the block to the repository's own %s after its lines, and the notice asks to delete repeated text",
  async (path, name) => {
    const own = "# Own doc\n\nThe repository's own copy of the procedure.\n";
    expect(
      await upgraded({
        path,
        next: `# Doc\n\n${block(name, "- rule v2")}\n`,
        ours: own,
      }),
    ).toEqual({
      outcome: "merge",
      reason: `added the missing ${name} block after the repository's lines; delete any repository text it repeats`,
      text: `${own}\n${block(name, "- rule v2")}\n`,
    });
  },
);

test.each(docBlocks)(
  "an upgrade rewrites the block in %s over a hand edit and keeps the repository's own lines outside it",
  async (path, name) => {
    const ours = `# Doc\n\nOwn fact.\n\n${block(name, "- rule v1\n- my own rule")}\n\nOwn closing line.\n`;
    expect(
      await upgraded({
        path,
        old: `# Doc\n\n${block(name, "- rule v1")}\n`,
        next: `# Doc\n\n${block(name, "- rule v2")}\n`,
        ours,
      }),
    ).toEqual({
      outcome: "merge",
      reason: `replaced a hand edit inside the ${name} block with the template's text; keep repository lines outside the block`,
      text: `# Doc\n\nOwn fact.\n\n${block(name, "- rule v2")}\n\nOwn closing line.\n`,
    });
  },
);

test("an upgrade adds the glossary's Marked block after the repository's own words, and keeps them", async () => {
  const old = "# Repository glossary\n\n### Domain words\n";
  const ours = `${old}\n**Zorb**:\nA word this repository owns.\n`;
  const added = block(glossaryBlock.block, "**ADR**:\nA decision record.");
  expect(
    await upgraded({
      path: glossaryBlock.file,
      old,
      next: `${old}\n${added}\n`,
      ours,
    }),
  ).toEqual({
    outcome: "merge",
    reason: `added the missing ${glossaryBlock.block} block after the repository's lines; delete any repository text it repeats`,
    text: `${ours}\n${added}\n`,
  });
});
