import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replayOutcomeFacts } from "../../../src/planted-faults/planted-faults.ts";
import {
  type Fault,
  recordFilePath,
} from "../../../src/planted-faults/records.ts";
import {
  type ReplayOutcome,
  runReplay,
} from "../../../src/planted-faults/replay.ts";
import {
  createPlantedFaultFixture,
  faultId,
  guarded,
  headOf,
  limitTests,
  type Planted,
  recorded,
  recordsFolder,
  rejection,
  sample,
  stepVariable,
  unguarded,
} from "../../support/planted-fault-in-process-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import { commit, gitOutput, worktrees } from "../../support/git-fixture.ts";

const { isolated, planted, repository } = createPlantedFaultFixture();

describe("runReplay", () => {
  const environment = { [stepVariable]: "120", FAULT_RESULT_STORE: "off" };

  async function replayedAll(
    root: string,
    ids: readonly string[] = [],
    env: Readonly<Record<string, string | undefined>> = environment,
  ) {
    return isolated(() =>
      runReplay(root, ids, { FAULT_RESULT_STORE: "off", ...env }),
    );
  }

  function outputOf(outcome: ReplayOutcome): string {
    if (outcome.kind !== "done")
      throw new Error(`${outcome.kind} carries no replay output.`);
    return outcome.output;
  }

  function killedAndSurvivor(): Planted & { survivor: Fault } {
    const subject = planted();
    const survivor: Fault = {
      ...subject.fault,
      id: faultId("weak"),
      title: "^L\\.weak ",
    };
    recorded(subject.root, [subject.fault, survivor]);
    return { ...subject, survivor };
  }

  test("succeeds and says so when every fault is KILLED", async () => {
    const subject = planted();
    recorded(subject.root, [subject.fault]);

    const run = await replayedAll(subject.root);

    expect(replayOutcomeFacts(run.result).causeCode).toBe("SUCCESS_UNCHANGED");
    const [verdict, summary, ...rest] = outputOf(run.result).split("\n");
    expect(verdict).toMatch(
      new RegExp(
        `^KILLED ${subject.id} in [\\d.]+ s\\. Failed: L\\.refuses NaN \\| L\\.refuses NaN twice$`,
      ),
    );
    expect(summary).toMatch(
      new RegExp(
        `^1 of 1 planted faults KILLED in [\\d.]+ s, [\\d.]+ s per fault, with Bun ${Bun.version.replaceAll(".", "\\.")}\\.$`,
      ),
    );
    expect(rest).toEqual([""]);
    expect(run.stdout).toBe("");
    expect(run.stderr).toBe("");
    expect(worktrees(subject.root)).toEqual([subject.root]);
    expect(run.leftovers).toEqual([]);
  }, 60_000);

  test("replays every record in order and fails when one survives", async () => {
    const { root, id } = killedAndSurvivor();
    let wall = 0;

    const run = await isolated(async () => {
      const began = performance.now();
      try {
        return await runReplay(root, [], environment);
      } finally {
        wall = (performance.now() - began) / 1000;
      }
    });

    expect(replayOutcomeFacts(run.result).causeCode).toBe(
      "DOMAIN_FAULT_REPLAY_FAILED",
    );
    const lines = outputOf(run.result).split("\n");
    expect(lines[0]).toStartWith(`KILLED ${id} in `);
    expect(lines[1]).toStartWith("SURVIVED weak in ");
    expect(lines[2]).toBe(
      "Repair: change tests/limit.test.ts so that test fails with the patch applied. Done when bun run fault-replay weak passes.",
    );
    expect(lines[3]).toMatch(
      /^1 of 2 planted faults KILLED in [\d.]+ s, [\d.]+ s per fault, with Bun /,
    );
    expect(run.leftovers).toEqual([]);
    const seconds = (line: string | undefined, after: string) =>
      Number(line?.match(new RegExp(`${after}(\\d+\\.\\d)`))?.[1]);
    const first = seconds(lines[0], " in ");
    const second = seconds(lines[1], " in ");
    const total = seconds(lines[3], "KILLED in ");
    const each = seconds(lines[3], " s, ");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThanOrEqual(0);
    expect(first + second).toBeLessThanOrEqual(total + 0.2);
    expect(total).toBeLessThanOrEqual(wall + 0.06);
    expect(Math.abs(each * 2 - total)).toBeLessThanOrEqual(0.15);
  }, 60_000);

  test("replays only the records its ids name", async () => {
    const { root, id } = killedAndSurvivor();

    const run = await replayedAll(root, [id]);

    expect(replayOutcomeFacts(run.result).causeCode).toBe("SUCCESS_UNCHANGED");
    expect(outputOf(run.result)).not.toContain("SURVIVED");
    expect(outputOf(run.result)).toContain("1 of 1 planted faults KILLED in ");
  }, 60_000);

  test("refuses an unknown id before replaying anything", async () => {
    const { root, id } = killedAndSurvivor();

    const run = await replayedAll(root, [id, "nope", "gone"]);

    expect(run.result).toEqual({ kind: "unknown", unknown: ["nope", "gone"] });
    expect(replayOutcomeFacts(run.result)).toEqual({
      causeCode: "DOMAIN_FAULT_REPLAY_UNKNOWN_ID",
      message: `No fault record nope, gone in ${recordsFolder}. Repair: pass an id that folder lists.`,
      data: null,
    });
    expect(run.leftovers).toEqual([]);
  }, 60_000);

  test("reports an unknown id before it reads the step limit", async () => {
    const { root } = killedAndSurvivor();

    const run = await replayedAll(root, ["nope"], { [stepVariable]: "x" });

    expect(run.result).toEqual({ kind: "unknown", unknown: ["nope"] });
    expect(replayOutcomeFacts(run.result).message).toContain(
      "No fault record nope in ",
    );
  }, 60_000);

  test.each([
    ["no records folder", false],
    ["an empty records folder", true],
  ])(
    "says it checks nothing with %s",
    async (_name, createEmpty) => {
      const root = repository("planted-faults-empty-");
      commit(root, "base", { "package.json": "{}" });
      if (createEmpty)
        mkdirSync(join(root, recordsFolder), { recursive: true });

      const run = await replayedAll(root);

      expect(run.result).toEqual({ kind: "empty" });
      expect(replayOutcomeFacts(run.result)).toEqual({
        causeCode: "DOMAIN_FAULT_REPLAY_EMPTY",
        message: `${recordsFolder} has no fault record, so this gate checks nothing. Repair: add one with bun run planted-fault:add, or remove the fault-replay gate.`,
        data: null,
      });
    },
    60_000,
  );

  test("refuses a step limit that is not a positive number", async () => {
    const subject = planted();
    recorded(subject.root, [subject.fault]);

    const run = replayedAll(subject.root, [], { [stepVariable]: "-3" });

    expect(await rejection(run)).toBe(
      `${stepVariable} is '-3'. Repair: set it to a positive number of seconds, or unset it for 300 s.`,
    );
  }, 60_000);

  test("reports TIMEOUT with the limit in seconds and fails", async () => {
    const subject = planted();
    recorded(subject.root, [subject.fault]);

    const run = await replayedAll(subject.root, [], {
      [stepVariable]: "0.001",
    });

    expect(replayOutcomeFacts(run.result).causeCode).toBe(
      "DOMAIN_FAULT_REPLAY_FAILED",
    );
    expect(outputOf(run.result)).toContain(
      "did not finish within 0.001 s, so the planted fault has no verdict.",
    );
    expect(outputOf(run.result)).toContain("0 of 1 planted faults KILLED in ");
    expect(run.leftovers).toEqual([]);
  }, 60_000);

  test("replays uncommitted and untracked work, leaving the tree as it was", async () => {
    const root = repository("planted-faults-dirty-");
    commit(root, "base", {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      ".gitignore": "node_modules/\n",
      "src/limit.ts": unguarded,
    });
    const fault: Fault = {
      ...sample,
      id: faultId("dirty-limit"),
      patch: "tests/planted-faults/patches/dirty-limit.patch",
    };
    write(root, "src/limit.ts", guarded);
    write(
      root,
      fault.patch,
      gitOutput(root, "diff", "-R", "--", "src/limit.ts"),
    );
    write(root, "tests/limit.test.ts", limitTests);
    write(
      root,
      recordFilePath(fault.id),
      `${JSON.stringify(fault, null, 2)}\n`,
    );
    const head = headOf(root);
    const status = gitOutput(root, "status", "--porcelain");

    const run = await replayedAll(root);

    expect(replayOutcomeFacts(run.result).causeCode).toBe("SUCCESS_UNCHANGED");
    expect(outputOf(run.result)).toContain(`KILLED ${fault.id} in `);
    expect(headOf(root)).toBe(head);
    expect(gitOutput(root, "status", "--porcelain")).toBe(status);
    expect(readFileSync(join(root, "src/limit.ts"), "utf8")).toBe(guarded);
    expect(run.leftovers).toEqual([]);
  }, 60_000);

  test("replays a clean tree at its own head", async () => {
    const subject = planted();
    recorded(subject.root, [subject.fault]);
    const head = headOf(subject.root);
    const objects = gitOutput(subject.root, "count-objects");

    const run = await replayedAll(subject.root);

    expect(replayOutcomeFacts(run.result).causeCode).toBe("SUCCESS_UNCHANGED");
    expect(headOf(subject.root)).toBe(head);
    expect(gitOutput(subject.root, "status", "--porcelain")).toBe("");
    expect(gitOutput(subject.root, "count-objects")).toBe(objects);
  }, 60_000);
});
