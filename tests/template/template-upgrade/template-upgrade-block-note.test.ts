import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { triageLabelsBlockName } from "../../../scripts/check-standards-block.ts";
import { endMarker, startBlockMarker } from "../../../scripts/marked-block.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const labelsFile = "docs/agents/triage-labels.md";
const folder = ownedFolders();

const heading = "# Triage labels";
const oldNote =
  "Write this repository's own lines above or below the Marked block. Bootstrap wrote the block, and the Template upgrade rewrites it; a check refuses a hand edit inside it. List any label of this repository's own outside it.";
const labels = (body: string) =>
  `${startBlockMarker(triageLabelsBlockName)}\n${body}\n${endMarker(triageLabelsBlockName)}`;
const oldFile = `${heading}\n\n${oldNote}\n\n${labels("| v1 |")}\n`;
const newBlock = labels("Note inside the block.\n\n| v2 |");
const newFile = `${heading}\n\n${newBlock}\n`;

async function upgraded(ours: string) {
  const oldDir = folder("block-note-old-");
  const newDir = folder("block-note-new-");
  const oursDir = folder("block-note-ours-");
  write(oldDir, labelsFile, oldFile);
  write(newDir, labelsFile, newFile);
  write(oursDir, labelsFile, ours);
  const rows = await mergeTemplateUpgradeTrees(
    { oldFolder: oldDir, newFolder: newDir, targetFolder: oursDir },
    { kind: "one-package" },
  );
  const row = rows.find(({ path }) => path === labelsFile);
  return {
    outcome: row?.outcome,
    text: readFileSync(join(oursDir, labelsFile), "utf8"),
  };
}

test("the Template upgrade drops the note Bootstrap once wrote above a block, which the block now holds, and keeps the repository's own lines", async () => {
  expect(await upgraded(oldFile)).toEqual({ outcome: "take", text: newFile });
  const ours = `${heading}\n\nOur own label rule.\n\n${oldNote}\r\n\n${labels("| v1 |")}\n\nA closing line.\n`;
  expect(await upgraded(ours)).toEqual({
    outcome: "merge",
    text: `${heading}\n\nOur own label rule.\n\n${newBlock}\n\nA closing line.\n`,
  });
});

test("the Template upgrade keeps a note above a block that the repository reworded", async () => {
  const reworded = oldNote.replace("List any label", "List every label");
  const ours = `${heading}\n\n${reworded}\n\n${labels("| v1 |")}\n`;
  expect(await upgraded(ours)).toEqual({
    outcome: "merge",
    text: `${heading}\n\n${reworded}\n\n${newBlock}\n`,
  });
});
