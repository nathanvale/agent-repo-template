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

test("stopLiveGroups leaves alone a group whose child has finished", async () => {
  const child = startChild(["true"]);
  await child.finished;
  const started = Date.now();
  await stopLiveGroups(1_000);
  expect(Date.now() - started).toBeLessThan(500);
});
