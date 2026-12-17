import { expect, test } from "bun:test";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  gitHardening,
  gitStagedEnvironment,
} from "../../../scripts/git-environment.ts";
import {
  type Child,
  type Finished,
  startChild,
  startChildSession,
} from "../../../scripts/process-runner.ts";
import { boundedWait } from "../../support/bounded-wait.ts";
import { spawnBounded, watchLedger } from "../../support/process.ts";
import { signalGroupIfPresent } from "../../support/signal.ts";
import { testFolder } from "../../support/test-folder.ts";

const testTimeout = 30_000;
const reapBound = 10_000;
const ledgerBound = 10_000;
const finishBound = 10_000;

async function finishedWithin(child: Child): Promise<Finished> {
  return await boundedWait([child.finished], {
    limitMilliseconds: finishBound,
    what: "The child's finish",
  });
}

async function released(
  start: (root: string) => Child,
  check: (child: Child, root: string) => Promise<void>,
): Promise<void> {
  const root = testFolder("process-runner-");
  try {
    const child = start(root);
    try {
      await check(child, root);
    } finally {
      signalGroupIfPresent(child.pid, "SIGKILL");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function killProcessIfPresent(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (Reflect.get(Object(error), "code") !== "ESRCH") throw error;
  }
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (Reflect.get(Object(error), "code") === "ESRCH") return false;
    throw error;
  }
}

// Platform: an orphan is reaped by init or launchd, not by this process, so
// it can answer signal 0 for a while after it was killed.
function exited(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = setInterval(() => {
      const gone = !running(pid);
      if (!gone && Date.now() - started < reapBound) return;
      clearInterval(poll);
      resolve(gone);
    }, 5);
  });
}

test(
  "CE.a a child that hangs past its limit is stopped with its whole group and reported timed out",
  async () => {
    const limitMilliseconds = 5_000;
    const graceMilliseconds = 10_000;
    const lateness = 4_000;
    const started = Date.now();
    await released(
      (root) =>
        startChild(
          ["sh", "-c", `sleep 300 & echo $! > '${join(root, "pids")}'; wait`],
          { limitMilliseconds, graceMilliseconds },
        ),
      async (child, root) => {
        const run = await finishedWithin(child);
        const took = Date.now() - started;
        expect(took).toBeGreaterThanOrEqual(limitMilliseconds);
        expect(took).toBeLessThan(limitMilliseconds + lateness);
        expect(run.kind).toBe("exited");
        if (run.kind !== "exited") throw new Error("expected exited");
        expect(run.timedOut).toBe(true);
        expect(run.signalCode).toBe("SIGTERM");
        const grandchild = Number(readFileSync(join(root, "pids"), "utf8"));
        expect(await exited(grandchild)).toBe(true);
      },
    );
  },
  testTimeout,
);

test(
  "CE.b a stop that the child ignores escalates to SIGKILL for the whole group after the grace",
  async () => {
    const graceMilliseconds = 1_000;
    // Platform: a timer counts from the event loop's cached clock, which can
    // trail Date.now() by a few milliseconds, and Date.now() rounds to whole
    // milliseconds. A SIGKILL sent at once ends the run in a few milliseconds.
    const clockSlack = 100;
    await released(
      (root) =>
        startChild(
          [
            "sh",
            "-c",
            `trap '' TERM; sleep 300 & echo $! > '${join(root, "pids")}'; echo started >> '${join(root, "ledger")}'; wait`,
          ],
          { graceMilliseconds },
        ),
      async (child, root) => {
        await watchLedger(join(root, "ledger"), "started", ledgerBound).reached;
        const stopped = Date.now();
        child.stop();
        const run = await finishedWithin(child);
        expect(Date.now() - stopped).toBeGreaterThanOrEqual(
          graceMilliseconds - clockSlack,
        );
        expect(run.kind).toBe("exited");
        if (run.kind !== "exited") throw new Error("expected exited");
        expect(run.timedOut).toBe(false);
        expect(run.signalCode).toBe("SIGKILL");
        const grandchild = Number(readFileSync(join(root, "pids"), "utf8"));
        expect(await exited(grandchild)).toBe(true);
      },
    );
  },
  testTimeout,
);

test(
  "CE.c a child that finishes inside its limit reports both streams and its exit code",
  async () => {
    await released(
      () =>
        startChild(["sh", "-c", "echo out; echo err >&2; exit 3"], {
          limitMilliseconds: 20_000,
        }),
      async (child) => {
        expect(await child.finished).toEqual({
          kind: "exited",
          stdout: "out\n",
          stderr: "err\n",
          exitCode: 3,
          signalCode: null,
          timedOut: false,
        });
      },
    );
  },
  testTimeout,
);

test(
  "CE.e a child started with the default environment finds its repository from its own folder, not from the git location a hook exports",
  async () => {
    const runner = join(import.meta.dir, "../../../scripts/process-runner.ts");
    const hook = {
      GIT_DIR: "caller/.git",
      GIT_WORK_TREE: "caller",
      GIT_INDEX_FILE: "caller/.git/index",
      GIT_OBJECT_DIRECTORY: "caller/.git/objects",
      GIT_ALTERNATE_OBJECT_DIRECTORIES: "caller/.git/alternates",
      GIT_COMMON_DIR: "caller/.git",
    };
    const shown = [...Object.keys(hook), "CE_CALLER"];
    const report = `process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([name]) => ${JSON.stringify(shown)}.includes(name)))))`;
    const caller = `import { startChild } from ${JSON.stringify(runner)};
const child = await startChild([process.execPath, "-e", ${JSON.stringify(report)}], { limitMilliseconds: ${finishBound} }).finished;
process.stdout.write(child.stdout + child.stderr);`;

    const run = await spawnBounded([process.execPath, "-e", caller], {
      env: { ...process.env, ...hook, CE_CALLER: "kept" },
    });

    expect(run).toEqual({
      stdout: JSON.stringify({ CE_CALLER: "kept" }),
      stderr: "",
      exit: 0,
    });
  },
  testTimeout,
);

test(
  "CE.d a stop with a grace of zero sends SIGKILL to the whole group at once, so a child that ignores SIGTERM still dies",
  async () => {
    await released(
      (root) =>
        startChild(
          [
            "sh",
            "-c",
            `trap '' TERM; sleep 300 & echo $! > '${join(root, "pids")}'; echo started >> '${join(root, "ledger")}'; wait`,
          ],
          { graceMilliseconds: 0 },
        ),
      async (child, root) => {
        await watchLedger(join(root, "ledger"), "started", ledgerBound).reached;
        child.stop();
        const grandchild = Number(readFileSync(join(root, "pids"), "utf8"));
        expect(await exited(grandchild)).toBe(true);
        const run = await finishedWithin(child);
        expect(run.kind).toBe("exited");
        if (run.kind !== "exited") throw new Error("expected exited");
        expect(run.timedOut).toBe(false);
        expect(run.signalCode).toBe("SIGKILL");
      },
    );
  },
  testTimeout,
);

test(
  "a child started with the default environment sees a variable the caller set after the runner loaded",
  async () => {
    const name = "PROCESS_RUNNER_LATE_VARIABLE";
    expect(process.env[name]).toBeUndefined();
    process.env[name] = "set late";
    try {
      const child = startChild(
        [
          process.execPath,
          "-e",
          `process.stdout.write(process.env.${name} ?? "unset")`,
        ],
        { limitMilliseconds: finishBound },
      );
      expect(await finishedWithin(child)).toMatchObject({
        exitCode: 0,
        stdout: "set late",
      });
    } finally {
      Reflect.deleteProperty(process.env, name);
    }
  },
  testTimeout,
);

test(
  "CE.f calling stop on a settled child session does not arm an escalation timer that keeps the process alive",
  async () => {
    const runner = join(import.meta.dir, "../../../scripts/process-runner.ts");
    const graceMilliseconds = 2_000;
    const caller = `import { startChildSession } from ${JSON.stringify(runner)};
const session = startChildSession([process.execPath, "-e", "process.exit(0)"], { graceMilliseconds: ${graceMilliseconds} });
await session.finished;
session.stop();`;
    const started = Date.now();
    const run = await spawnBounded([process.execPath, "-e", caller], {
      boundMilliseconds: 10_000,
    });
    const elapsed = Date.now() - started;

    expect(run.exit).toBe(0);
    expect(elapsed).toBeLessThan(graceMilliseconds / 2);
  },
  testTimeout,
);

test(
  "CE.g stopping a child session with ownGroup false does not wait for a grandchild holding stderr open",
  async () => {
    const root = testFolder("process-runner-session-");
    let grandchild: number | undefined;
    try {
      const session = startChildSession(
        [
          "sh",
          "-c",
          `sleep 300 & echo $! > '${join(root, "pids")}'; echo started >> '${join(root, "ledger")}'; wait`,
        ],
        { ownGroup: false, graceMilliseconds: 500 },
      );
      try {
        await watchLedger(join(root, "ledger"), "started", ledgerBound).reached;
        grandchild = Number(readFileSync(join(root, "pids"), "utf8"));
        session.stop();
        const run = await finishedWithin({
          pid: session.pid,
          signal: () => {},
          stop: session.stop,
          finished: session.finished,
        });
        expect(run.kind).toBe("exited");
        if (run.kind !== "exited") throw new Error("expected exited");
        expect(run.timedOut).toBe(false);
        expect(run.incompleteStreams).toBe(true);
      } finally {
        session.stop();
        if (grandchild !== undefined && Number.isInteger(grandchild))
          killProcessIfPresent(grandchild);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  testTimeout,
);

test(
  "stopping a child with ownGroup false before its limit reports timedOut false even when the limit passes while draining open pipes",
  async () => {
    const root = testFolder("process-runner-stop-limit-");
    let grandchild: number | undefined;
    try {
      const child = startChild(
        [
          "sh",
          "-c",
          `sleep 300 & echo $! > '${join(root, "pids")}'; echo started >> '${join(root, "ledger")}'; wait`,
        ],
        {
          ownGroup: false,
          limitMilliseconds: 1_500,
          graceMilliseconds: 0,
          streamCloseMilliseconds: 3_000,
        },
      );
      try {
        await watchLedger(join(root, "ledger"), "started", ledgerBound).reached;
        grandchild = Number(readFileSync(join(root, "pids"), "utf8"));
        child.stop();
        const run = await finishedWithin(child);
        expect(run.kind).toBe("exited");
        if (run.kind !== "exited") throw new Error("expected exited");
        expect(run.timedOut).toBe(false);
        expect(run.signalCode).toBe("SIGKILL");
        expect(run.incompleteStreams).toBe(true);
      } finally {
        child.stop();
        if (grandchild !== undefined && Number.isInteger(grandchild))
          killProcessIfPresent(grandchild);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  testTimeout,
);

test(
  "CE.h writing or ending input on a child session after exit does not cause an unhandled rejection",
  async () => {
    const runner = join(import.meta.dir, "../../../scripts/process-runner.ts");
    const caller = `import { startChildSession } from ${JSON.stringify(runner)};
const session = startChildSession([process.execPath, "-e", "setTimeout(() => process.exit(0), 50)"]);
session.write(new Uint8Array(2 * 1024 * 1024));
session.endInput();
await session.finished;
await new Promise((resolve) => setTimeout(resolve, 50));`;
    const run = await spawnBounded([process.execPath, "-e", caller], {
      boundMilliseconds: 5_000,
    });

    expect(run.exit).toBe(0);
    expect(run.stderr).toBe("");
  },
  testTimeout,
);

test("CE.i gitStagedEnvironment keeps every gitHardening variable with and without GIT_INDEX_FILE inside the git folder", async () => {
  const root = testFolder("process-runner-staged-");
  try {
    const init = await spawnBounded(["git", "init", "--quiet"], { cwd: root });
    expect(init.exit).toBe(0);
    const expectedHardening = {
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_REPLACE_OBJECTS: "1",
    };
    expect(gitHardening).toEqual(expectedHardening);

    const baseEnv = {
      PATH: process.env.PATH,
      GIT_DIR: "/other/.git",
      GIT_OPTIONAL_LOCKS: "1",
    };

    const withoutIndex = gitStagedEnvironment(root, baseEnv);
    expect(withoutIndex.kind).toBe("environment");
    if (withoutIndex.kind !== "environment") return;
    expect(withoutIndex.env).toMatchObject(expectedHardening);
    expect(withoutIndex.env.GIT_DIR).toBeUndefined();
    expect(withoutIndex.env.GIT_INDEX_FILE).toBeUndefined();

    const insideIndex = join(root, ".git", "next-index");
    writeFileSync(insideIndex, "");
    const withInsideIndex = gitStagedEnvironment(root, {
      ...baseEnv,
      GIT_INDEX_FILE: insideIndex,
    });
    expect(withInsideIndex.kind).toBe("environment");
    if (withInsideIndex.kind !== "environment") return;
    expect(withInsideIndex.env).toMatchObject({
      ...expectedHardening,
      GIT_INDEX_FILE: realpathSync(insideIndex),
    });
    expect(withInsideIndex.env.GIT_DIR).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the process runner and git environment modules import only Node's own modules and each other, so a fixture repository can copy them byte for byte", () => {
  const importsOf = (relative: string) => {
    const source = readFileSync(join(import.meta.dir, relative), "utf8");
    return [
      ...source.matchAll(/\bfrom\s+"([^"]+)"|\bimport\s*\(\s*"([^"]+)"/g),
    ].map(([, from, dynamic]) => from ?? dynamic ?? "");
  };
  const runnerImports = importsOf("../../../scripts/process-runner.ts");
  const gitEnvImports = importsOf("../../../scripts/git-environment.ts");

  expect(runnerImports.length).toBeGreaterThan(0);
  expect(runnerImports.filter((name) => !name.startsWith("node:"))).toEqual([
    "./git-environment.ts",
  ]);
  expect(gitEnvImports.length).toBeGreaterThan(0);
  expect(gitEnvImports.filter((name) => !name.startsWith("node:"))).toEqual([]);
});

test(
  "startChild runs a pinned-Bun child as the leader of its own process group (pgid === pid)",
  async () => {
    const child = startChild(
      [
        process.execPath,
        "-e",
        "const g = Bun.spawnSync(['ps', '-o', 'pgid=', '-p', String(process.pid)]); process.stdout.write(process.pid + ' ' + g.stdout.toString().trim());",
      ],
      { limitMilliseconds: finishBound },
    );
    const run = await finishedWithin(child);
    expect(run.kind).toBe("exited");
    if (run.kind !== "exited") throw new Error("expected exited");
    const [pid, pgid] = run.stdout.trim().split(" ");
    expect({ pid, pgid }).toEqual({
      pid: String(child.pid),
      pgid: String(child.pid),
    });
  },
  testTimeout,
);
