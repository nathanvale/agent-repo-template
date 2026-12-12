import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { tasksRunFixture } from "../../support/tasks-run-fixture.ts";
import { toolEnv } from "../../support/tool-env.ts";

setDefaultTimeout(300_000);

const cli = join(ROOT, "src", "cli.ts");
const noisyLine = "noisy success line";
const failureLine = "planted failure";

function withFixture(
  testScript: string,
  run: (root: string) => void,
  prefix = "tasks-run-",
): void {
  const root = tasksRunFixture(prefix, testScript);
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function tasksRun(
  root: string,
  options: {
    json?: boolean;
    path?: string;
    extra?: string[];
    tasks?: string[];
  } = {},
) {
  const ran = Bun.spawnSync(
    [
      process.execPath,
      cli,
      "tasks",
      "run",
      ...(options.tasks ?? ["test"]),
      "--root",
      root,
      ...(options.extra ?? []),
      ...(options.json === true ? ["--json"] : []),
    ],
    {
      env: toolEnv(options.path === undefined ? {} : { PATH: options.path }),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 240_000,
      killSignal: "SIGKILL",
    },
  );
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

function cachedTasks(stdout: string): number | undefined {
  const cached = /Cached: (\d+) cached/.exec(stdout)?.[1];
  return cached === undefined ? undefined : Number(cached);
}

test("a failing task is refused, and the plain refusal names the task, a log file holding the failure, the failure output and a repair", () => {
  withFixture(
    `echo ${noisyLine} && echo ${failureLine} 1>&2 && exit 1`,
    (root) => {
      const plain = tasksRun(root);
      const logFile =
        / \(log: (\S+turbo-test\.log)\)/.exec(plain.stderr)?.[1] ?? "";
      expect({
        exitCode: plain.exitCode,
        stdout: plain.stdout,
        named: plain.stderr.includes("failed: //#test (log: "),
        showsFailure: plain.stderr.includes(failureLine),
        repair: /Repair: read each failed task's log file/.test(plain.stderr),
        cause: plain.stderr.endsWith("[DOMAIN_TASKS_FAILED]\n"),
        logExists: existsSync(logFile),
      }).toEqual({
        exitCode: 3,
        stdout: "",
        named: true,
        showsFailure: true,
        repair: true,
        cause: true,
        logExists: true,
      });
      expect(readFileSync(logFile, "utf8")).toContain(failureLine);
      const json = tasksRun(root, { json: true });
      expect(json.exitCode, `${json.stderr}${json.stdout}`).toBe(3);
      expect(JSON.parse(json.stdout)).toMatchObject({
        result: {
          commandIdentity: "bun-typescript-template.tasks.run",
          causeCode: "DOMAIN_TASKS_FAILED",
          data: {
            failed: [{ packageName: "//", task: "test", logFile }],
          },
        },
      });
    },
  );
});

test("a failed task whose log file does not exist is named as missing, kept as structured data, and the refusal points at the turbo output, not a log to read", () => {
  withFixture(
    `echo ${failureLine} 1>&2; rm -f .turbo/turbo-test.log; exit 1`,
    (root) => {
      const plain = tasksRun(root);
      expect(plain.exitCode, `${plain.stderr}${plain.stdout}`).toBe(3);
      expect(plain.stderr).toContain("(missing)");
      expect(plain.stderr).toContain(
        "Repair: read the turbo output above for why turbo stopped",
      );
      expect(plain.stderr).not.toContain("read each failed task's log file");
      const json = tasksRun(root, { json: true });
      const failed: unknown = Reflect.get(
        Object(Reflect.get(Object(JSON.parse(json.stdout)), "result")),
        "data",
      );
      expect(failed).toMatchObject({
        failed: [{ task: "test", logMissing: true }],
      });
      expect(JSON.stringify(failed)).not.toContain("(missing)");
    },
  );
});

test("a failure with a long log keeps the message under 1,900 characters and still ends with the repair", () => {
  withFixture(
    `i=0; while [ $i -lt 400 ]; do echo ${failureLine} line $i 1>&2; i=$((i+1)); done; exit 1`,
    (root) => {
      const ran = tasksRun(root, { json: true });
      const message = String(
        Reflect.get(Object(JSON.parse(ran.stdout)), "message"),
      );
      expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
      expect(message.length).toBeLessThanOrEqual(1_900);
      expect(message).toMatch(/Repair: read each failed task's log file.*$/);
    },
  );
});

test("a run that wrote no summary says why no task can be named", () => {
  withFixture(`echo ${noisyLine}`, (root) => {
    writeFileSync(join(root, "turbo.json"), "{ not json");
    const ran = tasksRun(root);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.stderr).toContain(
      "turbo wrote no run summary, so no failed task can be named",
    );
    expect(ran.stderr).toContain(
      "Repair: read the turbo output above for why turbo stopped",
    );
    expect(ran.stderr).not.toContain("log file");
  });
});

test("a root whose folder holds a space still names the failed task and its log file", () => {
  withFixture(
    `echo ${failureLine} 1>&2 && exit 1`,
    (root) => {
      const ran = tasksRun(root);
      expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
      expect(ran.stderr).toContain("failed: //#test (log: ");
      expect(ran.stderr).toContain("Repair: read each failed task's log file");
    },
    "tasks run space-",
  );
});

test("a passing run keeps task output out of the agent's view and reports the totals", () => {
  withFixture(`echo ${noisyLine}`, (root) => {
    const ran = tasksRun(root);
    expect({
      exitCode: ran.exitCode,
      noisy: ran.stdout.includes(noisyLine),
      passed: ran.stdout.startsWith("turbo run test passed: Tasks:"),
      stderr: ran.stderr,
    }).toEqual({ exitCode: 0, noisy: false, passed: true, stderr: "" });
  });
});

test("--force ignores the cache that an earlier run filled", () => {
  withFixture(`echo ${noisyLine}`, (root) => {
    tasksRun(root);
    const replayed = tasksRun(root);
    const forced = tasksRun(root, { extra: ["--force"] });
    expect({
      replayed: cachedTasks(replayed.stdout),
      forced: cachedTasks(forced.stdout),
    }).toEqual({ replayed: 1, forced: 0 });
  });
});

test("a missing turbo binary is refused with an install repair", () => {
  withFixture(`echo ${noisyLine}`, (root) => {
    rmSync(join(root, "node_modules", ".bin", "turbo"));
    const ran = tasksRun(root);
    expect({ exitCode: ran.exitCode, stdout: ran.stdout }).toEqual({
      exitCode: 3,
      stdout: "",
    });
    expect(ran.stderr).toEndWith(
      "does not exist. Repair: run bun install --frozen-lockfile in the repository root, then run the same tasks again. [DOMAIN_PROGRAM_MISSING]\n",
    );
  });
});

test("a missing turbo with eight long --filter values keeps its message bounded, with its cause and install repair", () => {
  withFixture(`echo ${noisyLine}`, (root) => {
    rmSync(join(root, "node_modules", ".bin", "turbo"));
    const extra = Array.from({ length: 8 }, (_, index) => [
      "--filter",
      `${String(index)}${"f".repeat(255)}`,
    ]).flat();
    const ran = tasksRun(root, { json: true, extra });
    const message = String(
      Reflect.get(Object(JSON.parse(ran.stdout)), "message"),
    );
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(message.length).toBeLessThanOrEqual(1_900);
    expect(message).toContain("does not exist. Repair: run bun install");
  });
});

test("a missing env program is refused with a host-program repair, not an install repair", () => {
  withFixture(`echo ${noisyLine}`, (root) => {
    const ran = tasksRun(root, { path: join(root, "no-such-folder") });
    expect({ exitCode: ran.exitCode, stdout: ran.stdout }).toEqual({
      exitCode: 3,
      stdout: "",
    });
    expect(ran.stderr).toContain(
      "the env program is not on PATH. Repair: install the system env program (part of coreutils) so it is on PATH",
    );
    expect(ran.stderr).not.toContain("bun install");
    expect(ran.stderr).toEndWith("[DOMAIN_PROGRAM_MISSING]\n");
  });
});

test("a PATH-hashing task replays from cache when bun run has prepended this repository's node_modules/.bin folders, and misses when a real tool folder is added or a user's own package bin folder leads", () => {
  withFixture(`echo ${noisyLine}`, (root) => {
    const shellPath = toolEnv().PATH ?? "";
    const bunRunPath = [
      join(root, "node_modules", ".bin"),
      join(root, "..", "node_modules", ".bin"),
      shellPath,
    ].join(delimiter);
    const userPackageBin = [
      join(root, "..", "elsewhere", "node_modules", ".bin"),
      shellPath,
    ].join(delimiter);
    const runs = [
      shellPath,
      bunRunPath,
      [shellPath, join(root, "tools")].join(delimiter),
      userPackageBin,
    ].map((path) => tasksRun(root, { path }));
    expect({
      exitCodes: runs.map((run) => run.exitCode),
      cached: runs.map((run) => cachedTasks(run.stdout)),
    }).toEqual({ exitCodes: [0, 0, 0, 0], cached: [0, 1, 0, 0] });
  });
});

test("a failing task whose log passes 16 MB is still refused, and the message says why no task can be named", () => {
  withFixture(
    "head -c 17000000 /dev/zero | tr '\\0' x 1>&2; exit 1",
    (root) => {
      const ran = tasksRun(root, { json: true });
      const message = String(
        Reflect.get(Object(JSON.parse(ran.stdout)), "message"),
      );
      expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
      expect(message).toContain(
        "turbo wrote no run summary, so no failed task can be named",
      );
      expect(message.length).toBeLessThanOrEqual(1_900);
    },
  );
});

test("a failing run keeps the output of tasks that passed out of the refusal", () => {
  withFixture(`echo ${failureLine} 1>&2 && exit 1`, (root) => {
    const ran = tasksRun(root, { tasks: ["build", "test"] });
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    expect(ran.stderr).toContain(failureLine);
    expect(ran.stderr).not.toContain("build noise line");
  });
});
