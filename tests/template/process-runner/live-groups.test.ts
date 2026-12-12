import { expect, test } from "bun:test";
import { join } from "node:path";
import { startChild, stopLiveGroups } from "../../../scripts/process-runner.ts";
import { stopProcess } from "../../../scripts/test-run.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  groupAnswerWithin,
  groupGoneAnswers,
  watchLedger,
} from "../../support/process.ts";

const folder = ownedFolders();
const goneBound = 5_000;
const aboveLedgerGraceAndGoneBounds = 3 * goneBound;

test(
  "stopLiveGroups stops a detached group the Process runner started and still holds",
  async () => {
    const child = startChild(["sleep", "30"]);
    try {
      expect(() => process.kill(-child.pid, 0)).not.toThrow();
      await stopLiveGroups(1_000);
      expect(await groupAnswerWithin(child.pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
    } finally {
      stopProcess(child.pid, true);
    }
  },
  aboveLedgerGraceAndGoneBounds,
);

test(
  "stopLiveGroups ends a group that ignores SIGTERM with SIGKILL once its grace ends",
  async () => {
    const ledger = join(folder("live-groups-ledger-"), "ledger");
    const child = startChild([
      "sh",
      "-c",
      `trap '' TERM; echo ready > "$0"; exec sleep 30`,
      ledger,
    ]);
    const watch = watchLedger(ledger, "ready", goneBound);
    try {
      await watch.reached;
      expect(() => process.kill(-child.pid, 0)).not.toThrow();
      await stopLiveGroups(100);
      expect(await groupAnswerWithin(child.pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
    } finally {
      watch.stop();
      stopProcess(child.pid, true);
    }
  },
  aboveLedgerGraceAndGoneBounds,
);

test(
  "stopLiveGroups stops a group whose leader finished while a member it left behind still lives",
  async () => {
    const child = startChild(["sh", "-c", "sleep 30 >/dev/null 2>&1 &"]);
    try {
      await child.finished;
      expect(() => process.kill(-child.pid, 0)).not.toThrow();
      await stopLiveGroups(100);
      expect(await groupAnswerWithin(child.pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
    } finally {
      stopProcess(child.pid, true);
    }
  },
  aboveLedgerGraceAndGoneBounds,
);

test(
  "stopLiveGroups sends SIGKILL to a group a test started during the grace",
  async () => {
    const ledger = join(folder("live-groups-late-ledger-"), "ledger");
    const held = startChild([
      "sh",
      "-c",
      `trap '' TERM; echo ready > "$0"; exec sleep 30`,
      ledger,
    ]);
    const watch = watchLedger(ledger, "ready", goneBound);
    let late: ReturnType<typeof startChild> | undefined;
    try {
      await watch.reached;
      const stopping = stopLiveGroups(100);
      const started = startChild(["sleep", "30"]);
      late = started;
      expect(() => process.kill(-started.pid, 0)).not.toThrow();
      await stopping;
      expect(await groupAnswerWithin(held.pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
      expect(await groupAnswerWithin(started.pid, goneBound)).toBeOneOf(
        groupGoneAnswers,
      );
    } finally {
      watch.stop();
      stopProcess(held.pid, true);
      if (late !== undefined) stopProcess(late.pid, true);
    }
  },
  aboveLedgerGraceAndGoneBounds,
);

test("stopLiveGroups leaves alone a group whose child has finished", async () => {
  const child = startChild(["true"]);
  await child.finished;
  const started = Date.now();
  await stopLiveGroups(1_000);
  expect(Date.now() - started).toBeLessThan(500);
});
