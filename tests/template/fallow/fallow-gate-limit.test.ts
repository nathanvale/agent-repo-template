import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { runFallowGate } from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { runFallowProcess } from "../../../generated-repository/scripts/fallow-process.ts";
import {
  ownedFolders,
  write,
  writeExecutable,
} from "../../support/fixture-files.ts";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();

function worktrees(root: string): number {
  return git(root, "worktree", "list").split("\n").length;
}

function fakeFallowFixture(script: string): string {
  const root = folder("fallow-gate-hung-");
  initRepository(root);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  const fallowBin = join(root, "node_modules/.bin/fallow");
  writeFileSync(fallowBin, script);
  chmodSync(fallowBin, 0o755);
  commitIn(root, "base", {
    ".gitignore": "node_modules\n",
    "package.json": '{"name":"fixture","private":true}\n',
    "src/index.ts": "export const one = 1;\n",
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  write(root, "src/index.ts", "export const one = 2;\n");
  git(root, "add", "--", "src/index.ts");
  return root;
}

function realFallowFixture(): string {
  const root = folder("fallow-gate-limit-");
  initRepository(root);
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  commitIn(root, "base", {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": '{"name":"fixture","private":true}\n',
    "src/index.ts": "export const one = 1;\n",
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

type RecordedPids = {
  readonly fallowPid: number;
  readonly grandchildPid: number;
};

function readRecordedPids(pidFile: string): RecordedPids | undefined {
  if (!existsSync(pidFile)) return undefined;
  const parts = readFileSync(pidFile, "utf8").trim().split(/\s+/);
  const fallowPid = Number(parts[0]);
  const grandchildPid = Number(parts[1]);
  if (
    !Number.isSafeInteger(fallowPid) ||
    fallowPid <= 0 ||
    !Number.isSafeInteger(grandchildPid) ||
    grandchildPid <= 0
  )
    return undefined;
  return { fallowPid, grandchildPid };
}

function forceKillProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
}

function forceKillRecordedGroup(pidFile: string): void {
  const recorded = readRecordedPids(pidFile);
  if (recorded === undefined) return;
  forceKillProcessGroup(recorded.fallowPid);
  try {
    process.kill(recorded.grandchildPid, "SIGKILL");
  } catch {
    return;
  }
}

function waitForRecordedPids(
  pidFile: string,
  timeoutMs: number,
): Promise<RecordedPids> {
  const existing = readRecordedPids(pidFile);
  if (existing !== undefined) return Promise.resolve(existing);
  return new Promise<RecordedPids>((resolve, reject) => {
    const watcher = watch(dirname(pidFile), () => {
      const recorded = readRecordedPids(pidFile);
      if (recorded === undefined) return;
      cleanup();
      resolve(recorded);
    });
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `Fake Fallow did not write ${pidFile} within ${timeoutMs} ms.`,
        ),
      );
    }, timeoutMs);
    function cleanup(): void {
      clearTimeout(timer);
      watcher.close();
    }
    const afterWatch = readRecordedPids(pidFile);
    if (afterWatch !== undefined) {
      cleanup();
      resolve(afterWatch);
    }
  });
}

function hangingFallowScript(pidFile: string, ignoreTerm: boolean): string {
  return `${[
    "#!/bin/sh",
    ...(ignoreTerm ? ['trap "" TERM'] : []),
    "sleep 300 &",
    `printf '%s %s\\n' "$$" "$!" > "${pidFile}.tmp"`,
    `mv "${pidFile}.tmp" "${pidFile}"`,
    "wait",
  ].join("\n")}\n`;
}

// Platform: an orphan is reaped by init or launchd, not by this process, so
// it can answer signal 0 for a while after it was killed.
function waitForExit(pid: number, boundMs = 2_000): Promise<boolean> {
  if (!processAlive(pid)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = setInterval(() => {
      const gone = !processAlive(pid);
      if (!gone && Date.now() - started < boundMs) return;
      clearInterval(poll);
      resolve(gone);
    }, 5);
  });
}

describe("the Fallow subprocess limit and cleanup", () => {
  test.each([
    ["exits on SIGTERM", false],
    ["traps SIGTERM and requires SIGKILL", true],
  ] as const)(
    "a fake Fallow that never exits (%s) is stopped at the limit with a Repair line, kills its process group and leaves no temp folder",
    async (_label, ignoreTerm) => {
      const pidFile = join(folder("fallow-gate-pid-"), "child.pid");
      const tempRoot = folder("fallow-gate-tmp-");
      const root = fakeFallowFixture(hangingFallowScript(pidFile, ignoreTerm));
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-install",
          join(repository, "generated-repository/scripts/check-fallow-gate.ts"),
          "--staged",
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            TMPDIR: tempRoot,
            FALLOW_GATE_TIMEOUT_MS: "2000",
          },
          stdout: "pipe",
          stderr: "pipe",
          detached: true,
        },
      );
      let hung = false;
      const watchdog = setTimeout(() => {
        hung = true;
        forceKillProcessGroup(child.pid);
        forceKillRecordedGroup(pidFile);
      }, 8_000);
      let stderr: string;
      let exitCode: number;
      try {
        [stderr, exitCode] = await Promise.all([
          new Response(child.stderr).text(),
          child.exited,
        ]);
      } finally {
        clearTimeout(watchdog);
      }
      expect(hung).toBe(false);
      expect(exitCode, stderr).toBe(2);
      expect(stderr).toContain("fallow audit did not finish within 2000 ms.");
      expect(stderr).toContain("Repair:");
      expect(worktrees(root)).toBe(1);
      expect(
        readdirSync(tempRoot).filter((name) =>
          name.startsWith("fallow-audit-"),
        ),
      ).toEqual([]);
      expect(existsSync(pidFile)).toBe(true);
      const recorded = readRecordedPids(pidFile);
      expect(recorded).toBeDefined();
      const grandchildAlive = processAlive(recorded?.grandchildPid ?? -1);
      if (grandchildAlive) forceKillRecordedGroup(pidFile);
      expect(grandchildAlive).toBe(false);
    },
    15_000,
  );

  test.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)(
    "sending %s to the gate stops Fallow's process group, removes the temp folder and worktree, and exits %d",
    async (signal, expectedCode) => {
      const pidFile = join(folder("fallow-gate-sig-pid-"), "child.pid");
      const tempRoot = folder("fallow-gate-sig-tmp-");
      const root = fakeFallowFixture(hangingFallowScript(pidFile, false));
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-install",
          join(repository, "generated-repository/scripts/check-fallow-gate.ts"),
          "--staged",
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            TMPDIR: tempRoot,
            FALLOW_GATE_TIMEOUT_MS: "10000",
          },
          stdout: "pipe",
          stderr: "pipe",
          detached: true,
        },
      );
      let hung = false;
      const watchdog = setTimeout(() => {
        hung = true;
        forceKillProcessGroup(child.pid);
        forceKillRecordedGroup(pidFile);
      }, 5_000);
      let recorded: RecordedPids | undefined;
      let exitCode: number;
      try {
        recorded = await waitForRecordedPids(pidFile, 3_000);
        expect(processAlive(recorded.grandchildPid)).toBe(true);
        process.kill(-child.pid, signal);
        exitCode = await child.exited;
      } finally {
        clearTimeout(watchdog);
      }
      const grandchildAliveAfterExit = processAlive(recorded.grandchildPid);
      if (grandchildAliveAfterExit) forceKillRecordedGroup(pidFile);
      const stderr = await new Response(child.stderr).text();
      expect(hung).toBe(false);
      expect(exitCode, stderr).toBe(expectedCode);
      expect(grandchildAliveAfterExit).toBe(false);
      expect(worktrees(root)).toBe(1);
      expect(
        readdirSync(tempRoot).filter((name) =>
          name.startsWith("fallow-audit-"),
        ),
      ).toEqual([]);
    },
    10_000,
  );

  test("a SIGTERM that lands while git adds the gate's worktree still removes the temp folder and worktree, stops Fallow and exits 143", async () => {
    const pidFile = join(folder("fallow-gate-add-pid-"), "child.pid");
    const tempRoot = folder("fallow-gate-add-tmp-");
    const tools = folder("fallow-gate-add-tools-");
    const root = fakeFallowFixture(hangingFallowScript(pidFile, false));
    const realGit = Bun.which("git") ?? "git";
    writeExecutable(
      tools,
      "git",
      `case " $* " in *" worktree add "*) kill -TERM "$PPID" ;; esac\nexec "${realGit}" "$@"`,
    );
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-install",
        join(repository, "generated-repository/scripts/check-fallow-gate.ts"),
        "--staged",
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${tools}${delimiter}${process.env.PATH ?? ""}`,
          TMPDIR: tempRoot,
          FALLOW_GATE_TIMEOUT_MS: "10000",
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const watchdog = setTimeout(() => child.kill("SIGKILL"), 8_000);
    await child.exited;
    clearTimeout(watchdog);
    forceKillRecordedGroup(pidFile);
    const stderr = await new Response(child.stderr).text();
    expect(child.signalCode, stderr).toBeNull();
    expect(child.exitCode, stderr).toBe(143);
    expect(worktrees(root)).toBe(1);
    expect(
      readdirSync(tempRoot).filter((name) => name.startsWith("fallow-audit-")),
    ).toEqual([]);
  }, 10_000);

  test("a SIGTERM that lands while the gate starts Fallow is caught by the gate, which stops Fallow's group and returns 143", async () => {
    const pidFile = join(folder("fallow-gate-start-pid-"), "child.pid");
    const root = fakeFallowFixture(hangingFallowScript(pidFile, false));
    const fallowProcess = join(
      repository,
      "generated-repository/scripts/fallow-process.ts",
    );
    const driver = [
      `import { runFallowProcess } from ${JSON.stringify(fallowProcess)};`,
      `const env = { ...process.env, FALLOW_GATE_TIMEOUT_MS: "10000" };`,
      `Object.defineProperty(env, "SIGNAL_WHILE_STARTING", { enumerable: true, get: () => { process.kill(process.pid, "SIGTERM"); return "1"; } });`,
      `const done = await runFallowProcess(${JSON.stringify(join(root, "node_modules/.bin/fallow"))}, ${JSON.stringify(root)}, [], env, (reason, repair) => new Error(reason + " Repair: " + repair));`,
      `process.stdout.write(String(done.code));`,
    ].join("\n");
    const gate = Bun.spawn([process.execPath, "--no-install", "-e", driver], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
    });
    const watchdog = setTimeout(() => {
      gate.kill("SIGKILL");
      forceKillRecordedGroup(pidFile);
    }, 8_000);
    let stdout: string;
    let stderr: string;
    try {
      [stdout, stderr] = await Promise.all([
        new Response(gate.stdout).text(),
        new Response(gate.stderr).text(),
        gate.exited,
      ]);
    } finally {
      clearTimeout(watchdog);
      forceKillRecordedGroup(pidFile);
    }
    expect(gate.signalCode, stderr).toBeNull();
    expect(stdout, stderr).toBe("143");
  });

  test("removes signal handlers after Fallow finishes", async () => {
    const root = realFallowFixture();
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const before = signals.map((signal) => process.listenerCount(signal));
    const done = await runFallowGate([], root, () => {}, process.env);
    expect(done.code, `${done.stderr}${done.stdout}`).toBe(0);
    const after = signals.map((signal) => process.listenerCount(signal));
    expect(after).toEqual(before);
  });

  test("a signal that stops git while it removes the gate's worktree leaves no worktree record and no temp folder", () => {
    const root = fakeFallowFixture("#!/bin/sh\nexit 0\n");
    const tempRoot = folder("fallow-gate-remove-tmp-");
    const tools = folder("fallow-gate-remove-tools-");
    const stopped = join(tools, "stopped");
    writeExecutable(
      tools,
      "git",
      `case " $* " in *" worktree remove "*) [ -e "${stopped}" ] || { : > "${stopped}"; kill -INT $$; } ;; esac\nexec "${Bun.which("git") ?? "git"}" "$@"`,
    );
    const child = Bun.spawnSync(
      [
        process.execPath,
        "--no-install",
        join(repository, "generated-repository/scripts/check-fallow-gate.ts"),
        "--staged",
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          PATH: `${tools}${delimiter}${process.env.PATH ?? ""}`,
          TMPDIR: tempRoot,
        },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 8_000,
      },
    );
    expect(existsSync(stopped)).toBe(true);
    expect(worktrees(root)).toBe(1);
    expect(child.stderr.toString()).toBe("");
    expect(child.exitCode, child.stdout.toString()).toBe(0);
    expect(readdirSync(tempRoot)).toEqual([]);
  }, 10_000);

  test("removes signal handlers when the staged gate cannot make its temp folder", () => {
    const root = fakeFallowFixture("#!/bin/sh\nexit 0\n");
    const gate = join(
      repository,
      "generated-repository/scripts/check-fallow-gate.ts",
    );
    const driver = [
      `import { runFallowGate } from ${JSON.stringify(gate)};`,
      `const counts = () => ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => process.listenerCount(signal));`,
      `const before = counts();`,
      `const done = await runFallowGate(["--staged"], ${JSON.stringify(root)});`,
      `process.stderr.write(done.stderr);`,
      `process.stdout.write(JSON.stringify([done.code, before, counts()]));`,
    ].join("\n");
    const child = Bun.spawnSync(
      [process.execPath, "--no-install", "-e", driver],
      {
        cwd: root,
        env: { ...process.env, TMPDIR: join(root, "missing") },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 8_000,
      },
    );
    expect(child.stderr.toString()).toContain("fallow-audit-");
    expect(child.stdout.toString()).toBe("[2,[0,0,0],[0,0,0]]");
  }, 10_000);

  test.each(["0", "-5", "not-a-number", "1.5", "2147483648"] as const)(
    "refuses invalid FALLOW_GATE_TIMEOUT_MS=%s with a Repair line",
    async (badLimit) => {
      const root = realFallowFixture();
      const done = await runFallowGate([], root, () => {}, {
        ...process.env,
        FALLOW_GATE_TIMEOUT_MS: badLimit,
      });
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(2);
      expect(done.stderr).toContain("FALLOW_GATE_TIMEOUT_MS");
      expect(done.stderr).toContain("Repair:");
    },
  );

  test("detached: true gives Fallow its own process group (pgid === pid) and terminates its grandchild on timeout", async () => {
    const pidFile = join(folder("fallow-pgid-"), "child.pid");
    const script = `${[
      "#!/bin/sh",
      "sleep 300 &",
      'grandchild="$!"',
      'pgid="$(ps -o pgid= -p $$ | tr -d " ")"',
      `printf '%s %s %s\\n' "$$" "$grandchild" "$pgid" > "${pidFile}.tmp"`,
      `mv "${pidFile}.tmp" "${pidFile}"`,
      "wait",
    ].join("\n")}\n`;
    const root = fakeFallowFixture(script);
    const fallowBin = join(root, "node_modules/.bin/fallow");
    const makeFailure = (reason: string, repair: string) =>
      new Error(`${reason} Repair: ${repair}`);
    let caught: unknown;
    try {
      try {
        await runFallowProcess(
          fallowBin,
          root,
          [],
          { ...process.env, FALLOW_GATE_TIMEOUT_MS: "1000" },
          makeFailure,
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      if (caught instanceof Error)
        expect(caught.message).toContain("did not finish within 1000 ms");
      const parts = readFileSync(pidFile, "utf8").trim().split(/\s+/);
      const fallowPid = Number(parts[0]);
      const grandchildPid = Number(parts[1]);
      const pgid = Number(parts[2]);
      expect(pgid).toBe(fallowPid);
      expect(await waitForExit(grandchildPid)).toBe(true);
    } finally {
      forceKillRecordedGroup(pidFile);
    }
  });

  test("surfaces truncated Fallow output through makeFailure with a Repair line", async () => {
    const script = '#!/bin/sh\nprintf "abcdefghij"\n';
    const root = fakeFallowFixture(script);
    const fallowBin = join(root, "node_modules/.bin/fallow");
    const makeFailure = (reason: string, repair: string) =>
      new Error(`${reason} Repair: ${repair}`);
    let caught: unknown;
    try {
      await runFallowProcess(fallowBin, root, [], process.env, makeFailure, {
        maxOutputBytes: 4,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    if (caught instanceof Error) {
      expect(caught.message).toContain("passed 4 bytes and was cut");
      expect(caught.message).toContain("Repair:");
    }
  });

  test("surfaces genuine EPERM group-kill failure through makeFailure without throwing synchronously", async () => {
    const pidFile = join(folder("fallow-eperm-"), "child.pid");
    const root = fakeFallowFixture(hangingFallowScript(pidFile, false));
    const fallowBin = join(root, "node_modules/.bin/fallow");
    const makeFailure = (reason: string, repair: string) =>
      new Error(`${reason} Repair: ${repair}`);
    const eperm = Object.assign(new Error("Operation not permitted"), {
      code: "EPERM",
    });
    let caught: unknown;
    try {
      await runFallowProcess(
        fallowBin,
        root,
        [],
        { ...process.env, FALLOW_GATE_TIMEOUT_MS: "200" },
        makeFailure,
        {
          killProcess: (_pid, signal) => {
            if (signal === 0) return;
            throw eperm;
          },
        },
      );
    } catch (error) {
      caught = error;
    } finally {
      forceKillRecordedGroup(pidFile);
    }
    expect(caught).toBeInstanceOf(Error);
    if (caught instanceof Error) {
      expect(caught.message).toContain("Operation not permitted");
      expect(caught.message).toContain("Repair:");
    }
  });
});
