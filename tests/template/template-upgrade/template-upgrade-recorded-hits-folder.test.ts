import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  OLD_RECORDED_HITS_FILES,
  RECORDED_HITS_FILES,
  recordedHitsPaths,
} from "../../../src/shared/recipe.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/merge/merge.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const entries = [...OLD_RECORDED_HITS_FILES];

function trees(files: {
  readonly old: Record<string, string>;
  readonly next: Record<string, string>;
  readonly ours: Record<string, string>;
}) {
  const root = folder("recorded-hits-folder-");
  for (const [name, content] of Object.entries(files))
    for (const [path, text] of Object.entries(content))
      write(join(root, name), path, text);
  return {
    old: join(root, "old"),
    next: join(root, "next"),
    ours: join(root, "ours"),
  };
}

const emptyBefore = Object.fromEntries(entries.map(([, old]) => [old, "{}\n"]));
const emptyAfter = Object.fromEntries(
  entries.map(([current]) => [current, "{}\n"]),
);

describe("a Template upgrade moves each repository's own recorded hits into recorded-hits", () => {
  test("the old and new paths pair up, and each current path names its old one", () => {
    expect(entries.map(([current]) => current).toSorted()).toEqual(
      [
        ...RECORDED_HITS_FILES,
        "public-surface.json",
        "recorded-hits/eslint-suppressions.json",
        "recorded-hits/file-size.json",
        "recorded-hits/names-check.json",
        "recorded-hits/unused-terms.json",
      ].toSorted(),
    );
    for (const file of RECORDED_HITS_FILES)
      expect(recordedHitsPaths(file)).toEqual([
        file,
        String(OLD_RECORDED_HITS_FILES.get(file)),
      ]);
  });

  test("a repository's own list at the old path lands at the new path, and the old path goes", async () => {
    const owned = Object.fromEntries(
      entries.map(([, old], index) => [old, `{"owned":${index}}\n`]),
    );
    const { old, next, ours } = trees({
      old: emptyBefore,
      next: emptyAfter,
      ours: owned,
    });
    const rows = await mergeTemplateUpgradeTrees(old, next, ours, {});
    entries.forEach(([current, former], index) => {
      expect(readFileSync(join(ours, current), "utf8")).toBe(
        `{"owned":${index}}\n`,
      );
      expect(existsSync(join(ours, former))).toBe(false);
      const row = rows.find((each) => each.path === current);
      expect(row?.outcome).toBe("take");
      expect(row?.reason).toContain(former);
    });
  });

  test("a repository with no list at the old path gets the template's new one", async () => {
    const { old, next, ours } = trees({
      old: emptyBefore,
      next: emptyAfter,
      ours: { "README.md": "owned\n" },
    });
    await mergeTemplateUpgradeTrees(old, next, ours, {});
    for (const [current] of entries)
      expect(readFileSync(join(ours, current), "utf8")).toBe("{}\n");
  });

  test("a list already at the new path is never overwritten by the one at the old path", async () => {
    const first = entries[0];
    if (first === undefined) throw new Error("no recorded hits file is paired");
    const [current, former] = first;
    const { old, next, ours } = trees({
      old: emptyBefore,
      next: emptyAfter,
      ours: { [current]: '{"kept":true}\n', [former]: '{"stale":true}\n' },
    });
    await mergeTemplateUpgradeTrees(old, next, ours, {});
    const text = readFileSync(join(ours, current), "utf8");
    expect(text).toContain("kept");
    expect(text).not.toContain("stale");
  });

  test("every subset of the three moved Names check files migrates preserving owner content and leaves nothing under tests/template/", async () => {
    const namesMovePairs = [
      ["public-surface.json", "tests/template/names-check/public-surface.json"],
      [
        "recorded-hits/names-check.json",
        "tests/template/names-check/recorded-hits.json",
      ],
      [
        "recorded-hits/unused-terms.json",
        "tests/template/names-check/recorded-unused-terms.json",
      ],
    ] as const;

    for (let mask = 0; mask < 8; mask += 1) {
      const ours: Record<string, string> = { "README.md": "owned\n" };
      const old: Record<string, string> = {};
      const next: Record<string, string> = {};
      for (const [index, [current, former]] of namesMovePairs.entries()) {
        old[former] = '{"template":"old"}\n';
        next[current] = '{"template":"new"}\n';
        if ((mask & (1 << index)) !== 0) {
          ours[former] = `{"template":"old","owner":${mask},"slot":${index}}\n`;
        }
      }
      const tree = trees({ old, next, ours });
      await mergeTemplateUpgradeTrees(tree.old, tree.next, tree.ours, {});
      expect(existsSync(join(tree.ours, "tests/template"))).toBe(false);
      for (const [index, [current, former]] of namesMovePairs.entries()) {
        expect(existsSync(join(tree.ours, former))).toBe(false);
        const parsed = JSON.parse(
          readFileSync(join(tree.ours, current), "utf8"),
        ) as Record<string, unknown>;
        if ((mask & (1 << index)) === 0) {
          expect(parsed).toEqual({ template: "new" });
        } else if (current === "public-surface.json") {
          expect(parsed).toEqual({ template: "new", owner: mask, slot: index });
        } else {
          expect(parsed).toEqual({ template: "old", owner: mask, slot: index });
        }
      }
    }
  });
});
