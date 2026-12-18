import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  standardsBlockName,
  triageLabelsBlockName,
} from "../../../scripts/check-standards-block.ts";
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

async function upgraded(
  ours: string,
  { file = labelsFile, old = oldFile, next = newFile } = {},
) {
  const oldDir = folder("block-note-old-");
  const newDir = folder("block-note-new-");
  const oursDir = folder("block-note-ours-");
  write(oldDir, file, old);
  write(newDir, file, next);
  write(oursDir, file, ours);
  const rows = await mergeTemplateUpgradeTrees(
    { oldFolder: oldDir, newFolder: newDir, targetFolder: oursDir },
    { kind: "one-package" },
  );
  const row = rows.find(({ path }) => path === file);
  return {
    outcome: row?.outcome,
    text: readFileSync(join(oursDir, file), "utf8"),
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

test("the Template upgrade drops the three-line note Bootstrap once wrote above the coding standards block", async () => {
  const standards = (body: string) =>
    `${startBlockMarker(standardsBlockName)}\n${body}\n${endMarker(standardsBlockName)}`;
  const old = `# Coding standards\n\nWrite this repository's own rules in this file, above or below the Marked block.\nBootstrap wrote the block, and the Template upgrade rewrites it. Never edit\ninside it: a check refuses a hand edit and tells you to restore the block.\n\n${standards("| T1 |")}\n`;
  const next = `# Coding standards\n\n${standards("Note inside the block.\n\n| T1 |")}\n`;
  expect(
    await upgraded(old, { file: "CODING_STANDARDS.md", old, next }),
  ).toEqual({ outcome: "take", text: next });
});

test("the Template upgrade keeps the old note above a block when the template it moves to still writes it there", async () => {
  const next = `${heading}\n\n${oldNote}\n\n${labels("| v2 |")}\n`;
  expect(await upgraded(oldFile, { next })).toEqual({
    outcome: "take",
    text: next,
  });
});
