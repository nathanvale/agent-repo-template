import { describe, expect, test } from "bun:test";
import { commitIn } from "../../support/git-fixture.ts";
import { faultKeyIn } from "../../support/planted-fault-in-process-fixture.ts";
import {
  createPlantedFaultFixture,
  guarded,
  timeout,
} from "../../support/planted-fault-fixture.ts";

const { repositoryWithFault } = createPlantedFaultFixture();

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const seed = 399;
const unrelatedChanges = 12;

async function keyed() {
  const { root, id } = await repositoryWithFault({});
  const keyAt = (change?: Parameters<typeof faultKeyIn>[2]): string =>
    faultKeyIn(root, id, change);
  return { root, keyAt };
}

describe("the Fault key", () => {
  test(
    `FK.a stays the same across generated changes to files outside its parts (seed ${seed})`,
    async () => {
      const { root, keyAt } = await keyed();
      const first = keyAt();
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      const next = mulberry32(seed);
      const seen: string[] = [];
      for (let change = 0; change < unrelatedChanges; change += 1) {
        const folder = ["docs", "src/other", "tests/other", "."][
          Math.floor(next() * 4)
        ];
        const path = `${folder}/n${Math.floor(next() * 1_000_000)}.ts`;
        commitIn(root, `unrelated ${change}`, {
          [path]: `export const n = ${next()};\n`,
        });
        seen.push(keyAt());
      }
      expect(seen).toEqual(
        Array.from({ length: unrelatedChanges }, () => first),
      );
    },
    timeout,
  );

  test(
    "FK.b changes when a part changes: the patched file, the test file, each choice value, and an absent file made empty",
    async () => {
      const { root, keyAt } = await keyed();
      const keys = [keyAt()];
      keys.push(keyAt((parts) => ({ ...parts, storeVersion: "next" })));
      keys.push(keyAt((parts) => ({ ...parts, bunVersion: "0.0.0" })));
      keys.push(
        keyAt((parts) => ({
          ...parts,
          sharedFiles: [...parts.sharedFiles, "extra.txt"],
        })),
      );
      commitIn(root, "make mise.lock empty", { "mise.lock": "" });
      keys.push(keyAt());
      commitIn(root, "touch the patched file", {
        "src/limit.ts": `${guarded}// touched\n`,
      });
      keys.push(keyAt());
      commitIn(root, "touch the test file", {
        "tests/limit.test.ts": "// touched\n",
      });
      keys.push(keyAt());
      expect(new Set(keys).size).toBe(keys.length);
    },
    timeout,
  );

  test(
    "FK.c changes when the store format version given to the key builder changes",
    async () => {
      const { keyAt } = await keyed();
      expect(keyAt((parts) => ({ ...parts, storeVersion: "next" }))).not.toBe(
        keyAt(),
      );
    },
    timeout,
  );

  test(
    "FK.d changes when the Bun version given to the key builder changes",
    async () => {
      const { keyAt } = await keyed();
      expect(keyAt((parts) => ({ ...parts, bunVersion: "0.0.0" }))).not.toBe(
        keyAt(),
      );
    },
    timeout,
  );
});
