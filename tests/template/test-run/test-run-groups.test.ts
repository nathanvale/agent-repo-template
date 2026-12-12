import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startChild } from "../../../scripts/process-runner.ts";
import { runTests, stopProcess } from "../../../scripts/test-run.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  groupAnswerWithin,
  groupGoneAnswers,
  processWatchdog,
  watchLedger,
} from "../../support/process.ts";
import {
  outsideTestRun,
  testRunSpecimen,
} from "../../support/test-run-fixture.ts";

const folder = ownedFolders();
const runBound = 20_000;
const goneBound = 5_000;
const limitBound = 3_000;
const shortGrace = 200;

const heldGroup = (after: string) => `import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { startChild } from "../scripts/process-runner.ts";
test("leaves a detached group", async () => {
  const child = startChild(["sleep", "30"]);
  expect(() => process.kill(-child.pid, 0)).not.toThrow();
  appendFileSync(process.env.GROUP_LEDGER ?? "", \`\${child.pid}\\nready\\n\`);
  ${after}
}, 60_000);
`;

function heldCase(after: string) {
  const ledger = join(folder("test-run-groups-ledger-"), "ledger");
  return {
    ledger,
    root: testRunSpecimen(folder, { "tests/held.test.ts": heldGroup(after) }),
    env: outsideTestRun(folder("test-run-groups-temp-"), {
      GROUP_LEDGER: ledger,
    }),
    heldPid: () => Number(readFileSync(ledger, "utf8").split("\n")[0]),
  };
}

test(
  "the test run stops a detached group a test still holds when the run ends",
  async () => {
    const held = heldCase("");
    const run = await startChild([process.execPath, "scripts/test-run.ts"], {
      cwd: held.root,
      env: held.env,
      limitMilliseconds: runBound,
    }).finished;
    const pid = held.heldPid();
    try {
      expect(run).toMatchObject({ kind: "exited", exitCode: 0 });
      expect(await groupAnswerWithin(pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
    } finally {
      stopProcess(pid, true);
    }
  },
  processWatchdog(1),
);

test(
  "when the runner is gone, the preload stops a detached group a test still holds before it stops bun test",
  async () => {
    const held = heldCase("await new Promise(() => {});");
    const run = startChild([process.execPath, "scripts/test-run.ts"], {
      cwd: held.root,
      env: held.env,
      limitMilliseconds: runBound,
      graceMilliseconds: 0,
    });
    const watch = watchLedger(held.ledger, "ready", runBound);
    let pid = 0;
    try {
      await watch.reached;
      pid = held.heldPid();
      run.stop();
      await run.finished;
      expect(await groupAnswerWithin(pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
    } finally {
      run.stop();
      watch.stop();
      if (pid > 0) stopProcess(pid, true);
    }
  },
  processWatchdog(1),
);

test.each([
  ["ends on SIGTERM", "", "SIGTERM"],
  [
    "ignores SIGTERM until SIGKILL ends it after the grace",
    'process.on("SIGTERM", () => {});',
    "SIGKILL",
  ],
] as const)(
  "when the whole-run limit fires, bun test that %s leaves no detached group a test held",
  async (_, ignore, signalCode) => {
    const held = heldCase(`${ignore}\n  await new Promise(() => {});`);
    const started = Date.now();
    const result = await runTests([], {
      cwd: held.root,
      env: held.env,
      leftoverFolders: [],
      strict: false,
      report: () => {},
      limitMilliseconds: limitBound,
      graceMilliseconds: shortGrace,
    });
    const elapsed = Date.now() - started;
    const pid = held.heldPid();
    try {
      expect(result.signalCode).toBe(signalCode);
      expect(elapsed).toBeLessThan(limitBound + 1_500);
      expect(await groupAnswerWithin(pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
    } finally {
      stopProcess(pid, true);
    }
  },
  processWatchdog(1),
);
