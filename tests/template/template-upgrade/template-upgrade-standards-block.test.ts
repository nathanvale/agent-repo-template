import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startBlockMarker, endMarker } from "../../../scripts/marked-block.ts";
import { STANDARDS_BLOCK, STANDARDS_FILE } from "../../../src/shared/recipe.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/merge/merge.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const blockOf = (body: string) =>
  `${startBlockMarker(STANDARDS_BLOCK)}\n${body}\n${endMarker(STANDARDS_BLOCK)}`;
const fileOf = (head: string, body: string, tail: string) =>
  `${head}\n${blockOf(body)}\n${tail}\n`;

function trees(old: string, next: string, ours: string) {
  const oldDir = folder("standards-old-");
  const newDir = folder("standards-new-");
  const oursDir = folder("standards-ours-");
  write(oldDir, STANDARDS_FILE, old);
  write(newDir, STANDARDS_FILE, next);
  write(oursDir, STANDARDS_FILE, ours);
  return { oldDir, newDir, oursDir };
}

const outcome = (rows: readonly { path: string; outcome: string }[]) =>
  rows.find(({ path }) => path === STANDARDS_FILE)?.outcome;

test("the Template upgrade rewrites only the block and keeps the repository's own rules", async () => {
  const { oldDir, newDir, oursDir } = trees(
    fileOf("# Standards", "rule v1", ""),
    fileOf("# Standards", "rule v2", ""),
    fileOf(
      "# Standards\n\nOwn rule A.",
      "rule v1 edited by hand",
      "Own rule B.",
    ),
  );
  const rows = await mergeTemplateUpgradeTrees(oldDir, newDir, oursDir);
  expect(outcome(rows)).toBe("merge");
  expect(readFileSync(join(oursDir, STANDARDS_FILE), "utf8")).toBe(
    fileOf("# Standards\n\nOwn rule A.", "rule v2", "Own rule B."),
  );
});

test("a block that already matches is already applied and its file is not rewritten", async () => {
  const same = fileOf("# Mine", "rule v2", "Own rule.");
  const { oldDir, newDir, oursDir } = trees(
    fileOf("# Standards", "rule v1", ""),
    fileOf("# Standards", "rule v2", ""),
    same,
  );
  expect(
    outcome(await mergeTemplateUpgradeTrees(oldDir, newDir, oursDir)),
  ).toBe("already-applied");
  expect(readFileSync(join(oursDir, STANDARDS_FILE), "utf8")).toBe(same);
});

test("a file with no block goes through the ordinary merge", async () => {
  const { oldDir, newDir, oursDir } = trees(
    "# Old\n",
    fileOf("# New", "rule v2", ""),
    "# Old\n",
  );
  expect(
    outcome(await mergeTemplateUpgradeTrees(oldDir, newDir, oursDir)),
  ).toBe("take");
});
