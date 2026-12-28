import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { trialStep } from "../../../src/kernel-trial/kernel-trial.ts";
import { startChild } from "../../../scripts/process-runner.ts";
import {
  insideFolder,
  isMacosFolder,
  leftoverFolders,
  stopProcess,
  testRunFolderVariable,
} from "../../../scripts/test-run.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  processAlive,
  processWatchdog,
  spawnBounded,
  watchLedger,
} from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();
const runBound = 20_000;
const testFolderSource = readFileSync(
  join(import.meta.dir, "../../support/test-folder.ts"),
  "utf8",
);

function specimen(tests: Readonly<Record<string, string>>): string {
  return testRunSpecimen(folder, {
    "tests/support/test-folder.ts": testFolderSource,
    ...tests,
  });
}

function waitUntilGone(
  pids: readonly number[],
  folderPath: string,
  bound: number,
): Promise<{ readonly alive: number[]; readonly entries: string[] }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const poll = setInterval(() => {
      const alive = pids.filter(processAlive);
      const entries = readdirSync(folderPath);
      if (
        (alive.length > 0 || entries.length > 0) &&
        Date.now() - started < bound
      )
        return;
      clearInterval(poll);
      resolve({ alive, entries });
    }, 20);
  });
}

function readRecord(path: string) {
  const [
    created = "",
    runFolder = "",
    stateDir = "",
    tmpDir = "",
    tmp = "",
    temp = "",
  ] = readFileSync(path, "utf8").split("\n");
  return { created, runFolder, stateDir, tmpDir, tmp, temp };
}

const recordTestFolder = `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
import { testFolder } from "./support/test-folder.ts";
test("uses testFolder", () => {
  const created = testFolder("x-");
  writeFileSync(
    process.env.RECORD_FILE,
    [
      created,
      process.env.TEST_RUN_FOLDER ?? "",
      process.env.STATE_TEST_DIR ?? "",
      process.env.TMPDIR ?? "",
      process.env.TMP ?? "",
      process.env.TEMP ?? "",
    ].join("\\n"),
  );
});
`;

const hangAfterTestFolder = `import { test } from "bun:test";
import { appendFileSync } from "node:fs";
import { testFolder } from "./support/test-folder.ts";
test("hangs after testFolder", async () => {
  const created = testFolder("x-");
  const child = Bun.spawn(["sleep", "307"]);
  appendFileSync(
    process.env.HANG_LEDGER,
    \`\${process.pid}\\n\${child.pid}\\n\${created}\\nready\\n\`,
  );
  await new Promise(() => {});
}, 60_000);
`;

test("leftoverFolders includes STATE_TEST_DIR when set and non-empty", () => {
  const temp = folder("test-run-temp-");
  const stateDir = folder("test-run-state-");
  expect(leftoverFolders({ TMPDIR: temp, STATE_TEST_DIR: stateDir })).toContain(
    stateDir,
  );
  expect(leftoverFolders({ TMPDIR: temp, STATE_TEST_DIR: "" })).not.toContain(
    stateDir,
  );
  expect(
    leftoverFolders({
      TMPDIR: temp,
      STATE_TEST_DIR: stateDir,
      [testRunFolderVariable]: temp,
    }),
  ).toEqual([]);
});

test(
  "when STATE_TEST_DIR is set, testFolder lands inside the run folder under STATE_TEST_DIR and nothing is left after the run",
  async () => {
    const temp = folder("test-run-temp-");
    const stateDir = folder("test-run-state-");
    const recordFile = join(folder("test-run-record-"), "record.txt");
    const root = specimen({ "tests/state-folder.test.ts": recordTestFolder });
    const run = await spawnBounded([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: outsideTestRun(temp, {
        STATE_TEST_DIR: stateDir,
        RECORD_FILE: recordFile,
      }),
    });
    expect(run.exit).toBe(0);
    const recorded = readRecord(recordFile);
    expect(insideFolder(recorded.runFolder, stateDir)).toBe(true);
    expect(insideFolder(recorded.created, recorded.runFolder)).toBe(true);
    expect(recorded.stateDir).toBe(recorded.runFolder);
    expect(recorded.tmpDir).toBe(recorded.runFolder);
    expect(recorded.tmp).toBe(recorded.runFolder);
    expect(recorded.temp).toBe(recorded.runFolder);
    expect(readdirSync(stateDir)).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
  },
  processWatchdog(1),
);

test(
  "when STATE_TEST_DIR is empty, the run folder uses TMPDIR and leaves nothing behind",
  async () => {
    const temp = folder("test-run-temp-");
    const recordFile = join(folder("test-run-record-"), "record.txt");
    const root = specimen({ "tests/state-folder.test.ts": recordTestFolder });
    const run = await spawnBounded([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: outsideTestRun(temp, {
        STATE_TEST_DIR: "",
        RECORD_FILE: recordFile,
      }),
    });
    expect(run.exit).toBe(0);
    const recorded = readRecord(recordFile);
    expect(insideFolder(recorded.runFolder, temp)).toBe(true);
    expect(insideFolder(recorded.created, recorded.runFolder)).toBe(true);
    expect(readdirSync(temp)).toEqual([]);
  },
  processWatchdog(1),
);

test(
  "under CI with STATE_TEST_DIR set, a strict test run fails naming a fixed-path entry left in STATE_TEST_DIR",
  async () => {
    const temp = folder("test-run-temp-");
    const stateDir = folder("test-run-state-");
    const leftover = join(stateDir, "planted-state-leftover");
    const root = specimen({
      "tests/fixed.test.ts": `import { test } from "bun:test";\nimport { mkdirSync } from "node:fs";\ntest("writes in stateDir", () => { mkdirSync(${JSON.stringify(leftover)}); });\n`,
    });
    const run = await spawnBounded([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: outsideTestRun(temp, { STATE_TEST_DIR: stateDir, CI: "true" }),
    });
    expect(run.exit).toBe(1);
    expect(run.stderr).toContain(
      "entry(ies) in the system temp folder, outside the test run folder:",
    );
    expect(run.stderr).toContain(`\n  ${leftover}\n`);
  },
  processWatchdog(1),
);

test(
  "a strict test run names a new entry it cannot read inside instead of crashing on it",
  async () => {
    const temp = folder("test-run-temp-");
    const stateDir = folder("test-run-state-");
    const leftover = join(stateDir, "planted-unreadable-leftover");
    const root = specimen({
      "tests/unreadable.test.ts": `import { test } from "bun:test";\nimport { chmodSync, mkdirSync } from "node:fs";\ntest("leaves an unreadable folder", () => { mkdirSync(${JSON.stringify(leftover)}); chmodSync(${JSON.stringify(leftover)}, 0o000); });\n`,
    });
    try {
      const run = await spawnBounded(
        [process.execPath, "scripts/test-run.ts"],
        {
          cwd: root,
          env: outsideTestRun(temp, { STATE_TEST_DIR: stateDir, CI: "true" }),
        },
      );
      expect({
        exit: run.exit,
        named: run.stderr.includes(`\n  ${leftover}\n`),
        crashed: run.stderr.includes("EACCES"),
      }).toEqual({ exit: 1, named: true, crashed: false });
    } finally {
      if (existsSync(leftover)) chmodSync(leftover, 0o700);
    }
  },
  processWatchdog(1),
);

test(
  "when the launcher is killed with SIGKILL mid-test with STATE_TEST_DIR set, the watchdog removes the run folder and leaves nothing in STATE_TEST_DIR",
  async () => {
    const temp = folder("test-run-temp-");
    const stateDir = folder("test-run-state-");
    const ledger = join(folder("test-run-ledger-"), "ledger");
    const root = specimen({
      "tests/hang-state.test.ts": hangAfterTestFolder,
    });
    const run = startChild([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: outsideTestRun(temp, {
        STATE_TEST_DIR: stateDir,
        HANG_LEDGER: ledger,
      }),
      limitMilliseconds: runBound,
      graceMilliseconds: 0,
    });
    const watch = watchLedger(ledger, "ready", runBound);
    let pids: number[] = [];
    try {
      await watch.reached;
      run.stop();
      await run.finished;
      const lines = readFileSync(ledger, "utf8").split("\n");
      pids = lines.slice(0, 2).map(Number);
      const created = lines[2] ?? "";
      expect(pids.every((pid) => pid > 0)).toBe(true);
      expect(insideFolder(created, stateDir)).toBe(true);
      const after = await waitUntilGone(pids, stateDir, 2_000);
      expect(after.alive).toEqual([]);
      expect(after.entries).toEqual([]);
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      run.stop();
      watch.stop();
      for (const pid of pids) if (pid > 0) stopProcess(pid, true);
    }
  },
  processWatchdog(1),
);

test(
  "a strict test run ignores a directory named like Bun's own bun-node-<uid>-<build> folder in a system temp folder, and still names a lookalike directory and a file of that name in STATE_TEST_DIR",
  async () => {
    const temp = folder("test-run-temp-");
    const stateDir = folder("test-run-state-");
    const name = `bun-node-${process.getuid?.()}-${Bun.revision.slice(0, 9)}`;
    const own = join(temp, name);
    const lookalike = join(temp, `bun-node-${process.getuid?.()}-000000000`);
    const ownNameFile = join(stateDir, name);
    const root = specimen({
      "tests/bun-node.test.ts": `import { test } from "bun:test";\nimport { mkdirSync, writeFileSync } from "node:fs";\ntest("makes three", () => { mkdirSync(${JSON.stringify(own)}); mkdirSync(${JSON.stringify(lookalike)}); writeFileSync(${JSON.stringify(ownNameFile)}, ""); });\n`,
    });
    const run = await spawnBounded([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: outsideTestRun(temp, { STATE_TEST_DIR: stateDir, CI: "true" }),
    });
    expect(run.exit).toBe(1);
    expect(run.stderr).toContain(`\n  ${lookalike}\n`);
    expect(run.stderr).toContain(`\n  ${ownNameFile}\n`);
    expect(run.stderr).not.toContain(`\n  ${own}\n`);
  },
  processWatchdog(1),
);

test(
  "a strict test run still names a folder a test makes under a macOS service's name",
  async () => {
    const temp = folder("test-run-temp-");
    const made = join(temp, "com.apple.tipsd");
    const hidden = join(temp, "com.apple.hidden");
    const root = specimen({
      "tests/macos.test.ts": `import { test } from "bun:test";\nimport { mkdirSync } from "node:fs";\ntest("makes two", () => { mkdirSync(${JSON.stringify(made)}); mkdirSync(${JSON.stringify(hidden)}); if (process.platform === "darwin") Bun.spawnSync(["chflags", "hidden", ${JSON.stringify(hidden)}]); });\n`,
    });
    const run = await spawnBounded([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: outsideTestRun(temp, { CI: "true" }),
    });
    expect(run.exit, run.stderr).toBe(1);
    for (const path of [made, hidden])
      expect(run.stderr).toContain(`\n  ${path}\n`);
  },
  processWatchdog(1),
);

test.each([
  ["1048576 Directory\n", true],
  ["1081344 Directory\n", true],
  ["32768 Directory\n", false],
  ["2 Directory\n", false],
  ["1048576 Regular File\n", false],
  ["", false],
])(
  "an entry whose flags read %j counts as made by macOS: %p",
  (flags, made) => {
    expect(isMacosFolder("/entry", () => flags)).toBe(made);
  },
);

test("only a folder that macOS itself keeps from being removed counts as made by macOS", () => {
  const made = join(folder("test-run-macos-"), "com.apple.tipsd");
  mkdirSync(made);
  expect(
    [dirname(userInfo().homedir), process.execPath, made].map((path) =>
      isMacosFolder(path),
    ),
  ).toEqual([process.platform === "darwin", false, false]);
});

test(
  "changing STATE_TEST_DIR mid-run does not let testFolder escape the test run folder",
  async () => {
    const temp = folder("test-run-temp-");
    const outside = folder("test-run-outside-");
    const recordFile = join(folder("test-run-record-"), "escaped.txt");
    const root = specimen({
      "tests/escape.test.ts": `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
import { testFolder } from "./support/test-folder.ts";
test("mutates STATE_TEST_DIR", () => {
  process.env.STATE_TEST_DIR = ${JSON.stringify(outside)};
  const created = testFolder("escaped-");
  writeFileSync(
    process.env.RECORD_FILE,
    [created, process.env.TEST_RUN_FOLDER ?? ""].join("\\n"),
  );
});`,
    });
    const run = await spawnBounded([process.execPath, "scripts/test-run.ts"], {
      cwd: root,
      env: outsideTestRun(temp, { CI: "true", RECORD_FILE: recordFile }),
    });
    expect(run.exit).toBe(0);
    const [created = "", runFolder = ""] = readFileSync(
      recordFile,
      "utf8",
    ).split("\n");
    expect(insideFolder(created, runFolder)).toBe(true);
    expect(readdirSync(outside)).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
  },
  processWatchdog(1),
);

test(
  "a nested kernel-trial test run under CI ignores an unrelated entry created in the outer temp folder",
  async () => {
    const outerTemp = folder("test-run-outer-");
    const unrelated = join(outerTemp, "names-in-process-unrelated");
    const root = specimen({
      "tests/nested.test.ts": `import { test } from "bun:test";
import { mkdirSync } from "node:fs";
test("simulates concurrent same-user outer temp entry", () => {
  mkdirSync(${JSON.stringify(unrelated)});
});`,
    });
    const saved = {
      CI: process.env.CI,
      TMPDIR: process.env.TMPDIR,
      STATE_TEST_DIR: process.env.STATE_TEST_DIR,
      [testRunFolderVariable]: process.env[testRunFolderVariable],
    };
    process.env.CI = "true";
    process.env.TMPDIR = outerTemp;
    process.env.STATE_TEST_DIR = outerTemp;
    delete process.env[testRunFolderVariable];
    try {
      await trialStep(root, "test run", ["scripts/test-run.ts"], runBound);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    expect(readdirSync(outerTemp)).toEqual(["names-in-process-unrelated"]);
  },
  processWatchdog(1),
);
