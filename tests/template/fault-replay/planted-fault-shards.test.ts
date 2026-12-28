import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import {
  plantedFaultRecordsDir,
  selectFaultIds,
} from "../../../src/planted-faults/planted-faults.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { workflowOf } from "../../support/hosted-check-fixture.ts";
import {
  createPlantedFaultFixture,
  expectNoLeftovers,
  timeout,
  verdicts,
} from "../../support/planted-fault-fixture.ts";

function shardFaultIds(shard: string): readonly string[] {
  const selection = selectFaultIds(ROOT, [], undefined, shard);
  if (selection.kind !== "ids") throw new Error(`shard ${shard} chose nothing`);
  return selection.ids;
}

const { faultReplay, repositoryWithFault } = createPlantedFaultFixture();

describe("fault replay shards", () => {
  test("the nightly's shards hold every recorded planted fault exactly once, in near equal parts", () => {
    const recorded = readdirSync(join(ROOT, plantedFaultRecordsDir)).map(
      (file) => basename(file, ".json"),
    );
    const job = workflowOf("fault-replay-nightly.yml").jobs[
      "fault-replay-shard"
    ];
    const command = job?.steps.at(-1)?.run ?? "";
    const parts = (job?.strategy?.matrix.shard ?? []).map((shard) =>
      shardFaultIds(
        command
          .replace("bun run fault-replay --fresh --shard ", "")
          .replace("${{ matrix.shard }}", String(shard)),
      ),
    );

    expect(parts.flat().toSorted()).toEqual(recorded.toSorted());
    const sizes = parts.map((part) => part.length);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  });

  test.each(["0/2", "3/2", "1/0"])("refuses shard %s", (shard) => {
    expect(() => shardFaultIds(shard)).toThrow(
      `--shard ${shard} names no shard`,
    );
  });

  test(
    "--shard replays only its own part, and refuses a shard that would replay nothing",
    async () => {
      const { root } = await repositoryWithFault({ weak: "^L\\.weak " });
      const both = await faultReplay(root);
      const first = await faultReplay(root, ["--shard", "1/2"]);
      const second = await faultReplay(root, ["--shard", "2/2"]);
      expect(
        [...verdicts(first.lines), ...verdicts(second.lines)].toSorted(),
      ).toEqual(verdicts(both.lines).toSorted());
      expect(verdicts(first.lines)).toHaveLength(1);

      const empty = await faultReplay(root, ["--shard", "1/3"]);
      expect(empty.exit).toBe(3);
      expect(empty.stderr).toContain("so the count is at most 2");
      for (const others of [
        ["weak"],
        ["--id", "weak"],
        ["--changed-since", "HEAD"],
      ]) {
        const mixed = await faultReplay(root, [...others, "--shard", "1/2"]);
        expect(mixed.exit, `${others.join(" ")}: ${mixed.stderr}`).toBe(2);
        expect(mixed.stderr).toContain("bun run fault-replay --shard 1/4");
      }
      expectNoLeftovers(root, first.temporary);
    },
    timeout,
  );
});
