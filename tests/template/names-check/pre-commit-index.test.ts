import { describe, expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
import {
  formatted,
  hooks,
  preCommitFixture,
  sourcePath,
} from "../../support/pre-commit-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const realGateNoHang = "none";
const untilGateTreeEnds =
  'until grep -qx "gate tree ended" "$1"; do sleep 0.05; done';

describe.each(hooks)("$hook keeps its checks off Git's own index", (hook) => {
  test(
    "the side-by-side checks leave Git's index file in place, so none of them can miss it",
    async () => {
      const change = preCommitFixture(folder, hook);
      change.stagePartly([sourcePath]);
      const index = join(change.root, ".git/index");
      const before = statSync(index).ino;
      const done = await spawnBounded([".githooks/pre-commit"], {
        cwd: change.root,
        env: { ...change.env, HANG: realGateNoHang },
        processGroup: true,
      });
      expect(change.lines(), done.stderr).toContain("end fallow");
      expect(done.stderr).not.toContain(hook.repairs.fallow);
      expect(statSync(index).ino).toBe(before);
      expect(change.leftInGitFolder()).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "the lint check leaves Git's index file in place when a staged file was saved again unchanged",
    async () => {
      const change = preCommitFixture(folder, hook);
      const same = "src/same.ts";
      write(change.root, same, formatted);
      git(change.root, "add", "--", same);
      change.stagePartly([sourcePath]);
      const index = join(change.root, ".git/index");
      const before = statSync(index).ino;
      const done = await spawnBounded([".githooks/pre-commit"], {
        cwd: change.root,
        env: { ...change.env, TOUCH_AFTER_FORMAT: same },
        processGroup: true,
      });
      expect(change.lines(), done.stderr).toContain("end lint");
      expect(statSync(join(change.root, same)).mtime.getFullYear()).toBe(2020);
      expect(statSync(index).ino).toBe(before);
    },
    processWatchdog(1),
  );

  test(
    "a hook stopped while the Fallow gate writes its tree leaves no index copy, even after that write ends",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.signalled(
        { HANG: realGateNoHang, SLOW_GATE_TREE: "1" },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      const waited = await spawnBounded(
        ["sh", "-c", untilGateTreeEnds, "sh", change.steps],
        { cwd: change.root, env: change.env },
      );
      expect(waited.exit, waited.stderr).toBe(0);
      expect(change.leftInGitFolder()).toEqual([]);
    },
    processWatchdog(2),
  );
});
