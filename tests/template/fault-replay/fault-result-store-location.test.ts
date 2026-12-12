import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  faultResultStoreVariable,
  storeEntries,
} from "../../support/fault-result-store-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import {
  createPlantedFaultFixture,
  expectNoLeftovers,
  timeout,
  verdicts,
} from "../../support/planted-fault-fixture.ts";

const { faultReplay, folder, repositoryWithFault } =
  createPlantedFaultFixture();

const noStoreRepair = `Repair: set ${faultResultStoreVariable} to an absolute folder or to off, or set XDG_CACHE_HOME or HOME to an absolute folder.`;

function cacheEntries(cache: string): string[] {
  return [...new Bun.Glob("**/fault-results/*.json").scanSync(cache)];
}

type NoStoreCase = {
  readonly env: (temporary: string) => Record<string, string | undefined>;
  readonly reason: string | undefined;
};

const noStoreCases: readonly (readonly [string, NoStoreCase])[] = [
  [
    "set to off",
    { env: () => ({ [faultResultStoreVariable]: "off" }), reason: undefined },
  ],
  [
    "set to a relative folder",
    {
      env: () => ({ [faultResultStoreVariable]: "relative/store" }),
      reason: `${faultResultStoreVariable} is 'relative/store', neither an absolute folder nor off, so this run remembers no planted fault. ${noStoreRepair}`,
    },
  ],
  [
    "set empty",
    {
      env: () => ({ [faultResultStoreVariable]: "" }),
      reason: `${faultResultStoreVariable} is '', neither an absolute folder nor off, so this run remembers no planted fault. ${noStoreRepair}`,
    },
  ],
  [
    "unset with no cache folder",
    {
      env: () => ({
        [faultResultStoreVariable]: undefined,
        XDG_CACHE_HOME: "relative-cache",
        HOME: "relative-home",
      }),
      reason: `XDG_CACHE_HOME and HOME give no absolute cache folder, so this run remembers no planted fault. ${noStoreRepair}`,
    },
  ],
  [
    "set to a folder that cannot be written",
    {
      env: (temporary) => {
        write(temporary, "a-file", "not a folder\n");
        return {
          [faultResultStoreVariable]: join(temporary, "a-file", "store"),
        };
      },
      reason: undefined,
    },
  ],
];

describe("a replay with no usable Fault result store", () => {
  test.each(noStoreCases)(
    "FL.none %s replays every selected fault, says why and exits by its verdicts",
    async (name, { env, reason }) => {
      const { root, id } = await repositoryWithFault({
        again: "^L\\.refuses ",
      });
      const temporary = folder("fault-result-store-location-");
      const given = env(temporary);
      const ids = ["--id", id, "--id", "again"];

      for (const round of ["first", "second"]) {
        const run = await faultReplay(root, ids, { env: given });
        expect({ round, verdicts: verdicts(run.lines) }).toEqual({
          round,
          verdicts: [`KILLED ${id}`, "KILLED again"],
        });
        const output = run.lines.join("\n");
        if (reason !== undefined) expect(output).toContain(reason);
        if (name === "set to off")
          expect(output).not.toContain("Fault result store");
        if (name === "set to a folder that cannot be written")
          expect(output).toContain(
            `Could not write the Fault result store at ${given[faultResultStoreVariable] ?? ""} (`,
          );
        expect(run.exit).toBe(0);
        expectNoLeftovers(root, run.temporary);
      }
      expect(existsSync(join(root, "relative"))).toBe(false);
      expect(cacheEntries(root)).toEqual([]);
    },
    timeout,
  );

  test(
    "FL.verdicts a run with no store still exits 3 when a fault survives",
    async () => {
      const { root, id } = await repositoryWithFault({ weak: "^L\\.weak " });
      const run = await faultReplay(root, ["--id", id, "--id", "weak"], {
        env: { [faultResultStoreVariable]: "relative/store" },
      });
      expect(verdicts(run.lines).toSorted()).toEqual(
        [`KILLED ${id}`, "SURVIVED weak"].toSorted(),
      );
      expect(run.exit).toBe(3);
      expectNoLeftovers(root, run.temporary);
    },
    timeout,
  );
});

describe("where the Fault result store lives", () => {
  test(
    "FL.cache with the variable unset, the store sits under the cache folder",
    async () => {
      const { root, id } = await repositoryWithFault({});
      const cache = folder("fault-result-store-cache-");
      const run = await faultReplay(root, [id], {
        env: { [faultResultStoreVariable]: undefined, XDG_CACHE_HOME: cache },
      });
      expect(verdicts(run.lines)).toEqual([`KILLED ${id}`]);
      expect(run.exit).toBe(0);
      expect(cacheEntries(cache)).toHaveLength(1);
    },
    timeout,
  );

  test(
    "FL.explicit an explicit folder beats the cache folder",
    async () => {
      const { root, id } = await repositoryWithFault({});
      const cache = folder("fault-result-store-cache-");
      const store = join(folder("fault-result-store-explicit-"), "store");
      mkdirSync(cache, { recursive: true });
      const run = await faultReplay(root, [id], {
        env: { [faultResultStoreVariable]: store, XDG_CACHE_HOME: cache },
      });
      expect(verdicts(run.lines)).toEqual([`KILLED ${id}`]);
      expect(run.exit).toBe(0);
      expect(storeEntries(store).map((entry) => entry.id)).toEqual([id]);
      expect(cacheEntries(cache)).toEqual([]);
    },
    timeout,
  );
});
