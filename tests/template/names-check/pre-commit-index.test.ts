import { describe, expect, test } from "bun:test";
import { readdirSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import {
  ownedFolders,
  write,
  writeExecutable,
} from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
import {
  formatted,
  hooks,
  preCommitFixture,
  sourcePath,
  unformatted,
} from "../../support/pre-commit-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const realGateNoHang = "none";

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
    "the lint check reads the staged copy of a file edited again in the second it was staged",
    async () => {
      const change = preCommitFixture(folder, hook);
      const staged = new Date("2020-06-01T00:00:00Z");
      const settle = (path: string) =>
        utimesSync(join(change.root, path), staged, staged);
      git(change.root, "config", "core.trustctime", "false");
      write(change.root, sourcePath, unformatted);
      settle(sourcePath);
      git(change.root, "add", "--", sourcePath);
      const edited = unformatted.replace("2", "3");
      write(change.root, sourcePath, edited);
      settle(sourcePath);
      settle(".git/index");
      const done = await spawnBounded([".githooks/pre-commit"], {
        cwd: change.root,
        env: {
          ...change.env,
          FORMATTED: edited,
          TOUCH_AFTER_FORMAT: sourcePath,
          TZ: "UTC",
        },
        processGroup: true,
      });
      expect(change.lines(), done.stderr).toContain("end lint");
      expect(change.seenBy("lint.args")).toContain("--stdin");
    },
    processWatchdog(1),
  );

  test.each([
    ["mkdir", "gate's folder"],
    ["cp", "copy"],
  ] as const)(
    "a failed %s for the Fallow %s refuses the commit with a repair",
    async (tool) => {
      const change = preCommitFixture(folder, hook);
      const real = Bun.which(tool) ?? tool;
      writeExecutable(
        join(change.root, "../tools"),
        tool,
        `case "$*" in *.fallow*) echo "${tool}: no space" >&2; exit 1 ;; esac
exec "${real}" "$@"`,
      );
      const done = await change.commit({
        SIDE_BY_SIDE: String(hook.sideBySide.length - 1),
      });
      expect(done.exit, done.stderr).toBe(1);
      expect(done.stderr).toContain(
        `${tool}: no space\npre-commit: could not copy the Git index (above). Repair: `,
      );
      expect(change.commits()).toBe("1");
      expect(change.leftInGitFolder()).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "a failed removal of the Fallow gate's folder still removes the hook's temp folder",
    async () => {
      const change = preCommitFixture(folder, hook);
      writeExecutable(
        join(change.root, "../tools"),
        "rm",
        `"$REAL_RM" "$@"
case "$*" in *.fallow) echo "rm: not empty" >&2; exit 1 ;; esac`,
      );
      const done = await change.commit();
      expect(done.stderr).toContain("rm: not empty");
      expect(done.exit, done.stderr).toBe(0);
      expect(readdirSync(change.temporary)).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "a hook stopped while the Fallow gate writes its tree waits for that write to end and leaves no index copy",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.signalled(
        { HANG: realGateNoHang, SLOW_GATE_TREE: "1" },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expect(change.lines()).toContain("gate tree ended");
      expect(change.leftInGitFolder()).toEqual([]);
    },
    processWatchdog(1),
  );
});
