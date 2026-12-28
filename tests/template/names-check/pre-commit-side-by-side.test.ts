import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { startChild } from "../../../scripts/process-runner.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { git, worktrees } from "../../support/git-fixture.ts";
import {
  formatted,
  type Hook,
  hooks,
  preCommitFixture,
  sourcePath,
  templateHook,
  unformatted,
} from "../../support/pre-commit-fixture.ts";
import {
  processAlive,
  processWatchdog,
  type SignalAt,
  spawnBounded,
} from "../../support/process.ts";

const folder = ownedFolders();

const realGateNoHang = "none";
const namesLikeTheGate = [
  "check-fallow-gate.ts",
  "generated-repository/scripts/check-fallow-gate.ts",
  "bun --no-install scripts/check-fallow-gate.ts --staged.ts",
  "1 1 check-fallow-gate.ts",
  "line\n1 1 bun check-fallow-gate.ts",
  "fallow-gate.pid.ts",
] as const;

function expectNothingLeft(
  change: ReturnType<typeof preCommitFixture>,
  started: number,
): void {
  const pids = change
    .lines()
    .filter((line) => line.startsWith("pid "))
    .map((line) => Number(line.slice("pid ".length)));
  expect(pids, change.lines().join("\n")).toHaveLength(started);
  const left = pids.filter(processAlive);
  for (const pid of left) process.kill(pid, "SIGKILL");
  expect(left, change.lines().join("\n")).toEqual([]);
  expect(readdirSync(change.temporary)).toEqual([]);
  expect(worktrees(change.root)).toHaveLength(1);
  expect(change.leftInGitFolder()).toEqual([]);
  expect(existsSync(join(change.root, ".git/worktrees/tree"))).toBe(false);
}

const refusalOrder = [
  "names",
  "file-size",
  "format",
  "lint",
  "types",
  "fallow",
] as const;

function expectedRefusal(hook: Hook, refused: readonly string[]): string {
  const repairs = new Map<string, string>(Object.entries(hook.repairs));
  return refusalOrder
    .filter((name) => refused.includes(name))
    .map(
      (name) => `${name} first line\n${name} last line\n${repairs.get(name)}`,
    )
    .join("");
}

describe.each(hooks)("$hook runs its checks side by side", (hook) => {
  test(
    "every other check starts after formatting ends and before any of them ends",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.commit();
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(0);
      const lines = change.lines().filter((line) => line !== "all started");
      const count = hook.sideBySide.length;
      expect(lines.slice(0, 2)).toEqual(["start format", "end format"]);
      expect(lines.slice(2, 2 + count).toSorted()).toEqual(
        hook.sideBySide.map((name) => `start ${name}`),
      );
      expect(lines.slice(2 + count).toSorted()).toEqual(
        hook.sideBySide.map((name) => `end ${name}`),
      );
      expect(change.commits()).toBe("2");
      expect(readdirSync(change.temporary)).toEqual([]);
      expect(change.leftInGitFolder()).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "the names and file-size checks read the staged text from before formatting, and the commit holds the formatted text",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.commit();
      expect(done.exit, done.stderr).toBe(0);
      expect(
        Object.fromEntries(
          hook.sideBySide.map((name) => [name, change.seenBy(name)]),
        ),
      ).toEqual(
        Object.fromEntries(
          hook.sideBySide.map((name) => [
            name,
            name === "names" || name === "file-size" ? unformatted : formatted,
          ]),
        ),
      );
      expect(git(change.root, "show", `HEAD:${sourcePath}`)).toBe(
        formatted.trim(),
      );
    },
    processWatchdog(1),
  );

  test(
    "all failing checks print whole and in order, whatever order they speak in",
    async () => {
      const change = preCommitFixture(folder, hook);
      const refused = refusalOrder.filter(
        (name) => name === "format" || hook.sideBySide.some((s) => s === name),
      );
      const done = await change.commit({ REFUSED: refused.join(" ") });
      expect(done).toEqual({
        exit: 1,
        stdout: "",
        stderr: expectedRefusal(hook, refused),
      });
      expect(change.commits()).toBe("1");
    },
    processWatchdog(1),
  );

  test(
    "any one check that refuses, or that a signal kills, fails the commit",
    async () => {
      for (const name of ["format", ...hook.sideBySide]) {
        const refusing = preCommitFixture(folder, hook);
        expect(await refusing.commit({ REFUSED: name })).toEqual({
          exit: 1,
          stdout: "",
          stderr: expectedRefusal(hook, [name]),
        });
        const killed = preCommitFixture(folder, hook);
        const done = await killed.commit({ KILLED: name });
        expect(done.exit, `${name} killed: ${done.stderr}`).toBe(1);
        expect(done.stderr, `${name} killed`).toContain("Repair: ");
        expect(killed.commits()).toBe("1");
      }
    },
    processWatchdog(2 * (hook.sideBySide.length + 1)),
  );

  test(
    "a lint tool that cannot start fails the commit",
    async () => {
      const change = preCommitFixture(folder, hook);
      const eslint = join(change.root, "node_modules/.bin/eslint");
      write(change.root, "node_modules/.bin/eslint", "#!/missing/shell\n");
      chmodSync(eslint, 0o755);
      const done = await change.commit({ SIDE_BY_SIDE: "1" });
      expect(done.exit).toBe(1);
      expect(done.stderr).toContain(hook.repairs.lint);
    },
    processWatchdog(1),
  );

  test(
    "no check needs the index lock",
    async () => {
      const change = preCommitFixture(folder, hook);
      const last = hook === templateHook ? "types" : "lint";
      const done = await spawnBounded([".githooks/pre-commit"], {
        cwd: change.root,
        env: { ...change.env, HOLD_LOCK_UNTIL: `end ${last}` },
        processGroup: true,
      });
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(0);
      expect(change.lines()).toContain("locked");
      for (const name of hook.sideBySide)
        expect(change.seenBy(`${name}.locks`), name).toBe("0\n");
    },
    processWatchdog(1),
  );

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

  const signals = [
    ["SIGTERM", 143, "the hook alone", false],
    ["SIGHUP", 129, "the hook alone", false],
    ["SIGINT", 130, "the hook alone", false],
    ["SIGINT", 130, "its whole process group, as Ctrl-C does", true],
  ] as const satisfies readonly (readonly [
    SignalAt["signal"],
    number,
    string,
    boolean,
  ])[];
  test.each(signals)(
    "%s exits %d and leaves no process, temp folder, worktree or index copy when it reaches %s",
    async (signal, exit, _target, processGroup) => {
      const change = preCommitFixture(folder, hook);
      const done = await change.signalled({}, signal, processGroup);
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(
        exit,
      );
      expectNothingLeft(change, 2 * hook.sideBySide.length);
    },
    processWatchdog(1),
  );

  test.each([
    ["the lint loop", "checks", hook.sideBySide.length],
    ["the format loop", "format", 1],
  ] as const)(
    "a stopped hook leaves nothing of %s behind, whatever its partially staged files are called",
    async (_loop, hang, hanging) => {
      const change = preCommitFixture(folder, hook);
      change.stagePartly([sourcePath, ...namesLikeTheGate]);
      const done = await change.signalled(
        { HANG: hang, SIDE_BY_SIDE: String(hanging) },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expectNothingLeft(change, 2 * hanging);
    },
    processWatchdog(1),
  );

  test.each([
    ["lint", "checks", "partly", hook.sideBySide.length],
    ["lint", "checks", "wholly", hook.sideBySide.length],
    ["format", "format", "partly", 1],
  ] as const)(
    "a stopped hook also stops a %s tool whose parent has already gone (hanging: %s, staged %s)",
    async (name, hang, staged, hanging) => {
      const change = preCommitFixture(folder, hook);
      if (staged === "partly") change.stagePartly([sourcePath]);
      const done = await change.signalled(
        { ORPHAN: name, HANG: hang, SIDE_BY_SIDE: String(hanging) },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expectNothingLeft(change, 2 * hanging);
    },
    processWatchdog(1),
  );

  test(
    "a stopped hook also stops a process it has paused whose parent ends before the next listing",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.signalled(
        { END_PARENT_AFTER_LISTING: "1" },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expect(change.lines()).toContain("parent ended");
      expectNothingLeft(change, 2 * hook.sideBySide.length);
    },
    processWatchdog(1),
  );

  test(
    "a stopped hook also stops a process that a check starts while the hook lists them",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.signalled(
        { START_AFTER_LISTING: "1" },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expect(change.lines()).toContain("started after listing");
      expectNothingLeft(change, 2 * hook.sideBySide.length + 1);
    },
    processWatchdog(1),
  );

  test(
    "without ps, a stopped hook stops the Fallow gate, waits for the tools already running and leaves nothing behind",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.signalled({ NO_PS: "1" }, "SIGTERM");
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expect(
        change
          .lines()
          .filter((line) => line.startsWith("end ") && line !== "end format")
          .toSorted(),
      ).toEqual(
        hook.sideBySide
          .filter((name) => name !== "fallow")
          .map((name) => `end ${name}`),
      );
      expectNothingLeft(change, hook.sideBySide.length + 1);
    },
    processWatchdog(1),
  );
  test(
    "when git rev-parse --absolute-git-dir fails, clean_up never calls rm outside the hook temp folder",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await spawnBounded([".githooks/pre-commit"], {
        cwd: change.root,
        env: { ...change.env, FAIL_ABSOLUTE_GIT_DIR: "1" },
      });
      expect(done.exit).not.toBe(0);
      const outside = change
        .removedPaths()
        .filter(
          (path) =>
            !path.startsWith(`${change.temporary}/`) &&
            !path.startsWith(`${change.realTemporary}/`),
        );
      expect(outside, change.removedPaths().join("\n")).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "a hook temp folder removed while the checks run refuses the commit, even when every check passes",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await change.commit({ DROP_SCRATCH_DURING_LINT: "1" });
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(1);
      expect(done.stderr).toContain(
        "pre-commit: the lint check has no log, because the hook's temp folder went away while it ran. Repair: ",
      );
      expect(change.commits()).toBe("1");
    },
    processWatchdog(1),
  );

  test(
    "a stopped hook never signals a bystander process with parent 1 in another process group listed in tool.pids",
    async () => {
      const pidFile = join(folder("bystander-"), "pid");
      const launcher = startChild(
        [
          "sh",
          "-c",
          'sleep 300 </dev/null >/dev/null 2>&1 & printf "%s" "$!" > "$1.tmp" && mv "$1.tmp" "$1"',
          "sh",
          pidFile,
        ],
        { ownGroup: true },
      );
      await launcher.finished;
      const bystanderPid = Number(readFileSync(pidFile, "utf8").trim());
      expect(Number.isInteger(bystanderPid)).toBe(true);
      expect(bystanderPid).toBeGreaterThan(1);
      try {
        const info = Bun.spawnSync(
          ["ps", "-o", "ppid=", "-o", "pgid=", "-p", String(bystanderPid)],
          { stdout: "pipe", stderr: "ignore" },
        );
        const [ppid, pgid] = info.stdout
          .toString()
          .trim()
          .split(/\s+/)
          .map(Number);
        expect(ppid).toBe(1);
        expect(pgid).toBe(launcher.pid);
        const change = preCommitFixture(folder, hook);
        const done = await change.signalled(
          { PLANT_TOOL_PID: String(bystanderPid) },
          "SIGTERM",
        );
        expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(
          143,
        );
        expectNothingLeft(change, 2 * hook.sideBySide.length);
        expect(processAlive(bystanderPid)).toBe(true);
      } finally {
        if (processAlive(bystanderPid)) process.kill(bystanderPid, "SIGKILL");
      }
    },
    processWatchdog(1),
  );

  test(
    "without ps, a stopped hook omits settled checks and an ended Fallow gate from its stop list",
    async () => {
      const change = preCommitFixture(folder, hook);
      const done = await spawnBounded([".githooks/pre-commit"], {
        cwd: change.root,
        env: {
          ...change.env,
          HANG: "lint",
          NO_PS: "1",
          RECORD_STOP_LIST: "1",
        },
        signalAt: {
          ledger: change.steps,
          line: "hanging lint",
          signal: "SIGTERM",
        },
      });
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      const settled = new Map(
        change
          .lines()
          .filter((line) => line.startsWith("settled "))
          .map((line) => {
            const [, name, pid] = line.split(" ");
            return [name ?? "", Number(pid)] as const;
          }),
      );
      const stopped = change.stoppedPids();
      expect(stopped.length).toBeGreaterThan(0);
      for (const name of ["format", "names", "file-size", "fallow"] as const) {
        const pid = settled.get(name);
        expect(pid, `missing settled pid for ${name}`).toBeGreaterThan(1);
        expect(
          stopped,
          `${name} pid ${String(pid)} was in stop list: ${stopped.join(" ")}`,
        ).not.toContain(pid);
      }
      expectNothingLeft(change, 1);
    },
    processWatchdog(1),
  );
});

test(
  "a template hook stopped while the type check removes its staged tree leaves no temp folder",
  async () => {
    const change = preCommitFixture(folder, templateHook);
    const done = await change.signalled(
      { HANG: "", HOLD_REMOVAL: "1" },
      "SIGTERM",
    );
    expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
    expectNothingLeft(change, 1);
  },
  processWatchdog(1),
);

test(
  "when the hook's temp folder is removed before the types check resolves it, the commit is refused and rm never aims outside that temp folder",
  async () => {
    const change = preCommitFixture(folder, templateHook);
    const done = await spawnBounded([".githooks/pre-commit"], {
      cwd: change.root,
      env: {
        ...change.env,
        DROP_SCRATCH_BEFORE_TYPES: "1",
        SIDE_BY_SIDE: "1",
      },
    });
    const outside = change
      .removedPaths()
      .filter(
        (path) =>
          !path.startsWith(`${change.temporary}/`) &&
          !path.startsWith(`${change.realTemporary}/`) &&
          !path.startsWith(`${change.root}/.git/pre-commit-index.`) &&
          !path.startsWith(`${change.realRoot}/.git/pre-commit-index.`),
      );
    expect(outside, change.removedPaths().join("\n")).toEqual([]);
    expect(done.exit, done.stderr).toBe(1);
    expect(done.stderr).toContain(
      "pre-commit: could not prepare the staged tree (above). Repair: resolve the Git or filesystem error and retry. Done when git commit reaches the staged type check.",
    );
  },
  processWatchdog(1),
);
