import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync } from "node:fs";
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

const storeNote =
  /Could not (?:read|write) the Fault result store|remembers no planted fault|is not trusted/g;

function storeNotes(run: { readonly stdout: string; readonly stderr: string }) {
  const message = `${run.stdout}${run.stderr}`;
  return {
    count: [...message.matchAll(storeNote)].length,
    times: (note: string) => message.split(note).length - 1,
  };
}

type NoStoreCase = {
  readonly env: (temporary: string) => Record<string, string | undefined>;
  readonly notes: (temporary: string) => readonly string[];
};

const unwritableStore = (temporary: string): string =>
  join(temporary, "a-file", "store");

const noStoreCases: readonly (readonly [string, NoStoreCase])[] = [
  [
    "set to off",
    { env: () => ({ [faultResultStoreVariable]: "off" }), notes: () => [] },
  ],
  [
    "set to a relative folder",
    {
      env: () => ({ [faultResultStoreVariable]: "relative/store" }),
      notes: () => [
        `${faultResultStoreVariable} is 'relative/store', neither an absolute folder nor off, so this run remembers no planted fault. ${noStoreRepair}`,
      ],
    },
  ],
  [
    "set empty",
    {
      env: () => ({ [faultResultStoreVariable]: "" }),
      notes: () => [
        `${faultResultStoreVariable} is '', neither an absolute folder nor off, so this run remembers no planted fault. ${noStoreRepair}`,
      ],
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
      notes: () => [
        `XDG_CACHE_HOME and HOME give no absolute cache folder, so this run remembers no planted fault. ${noStoreRepair}`,
      ],
    },
  ],
  [
    "set to a folder that cannot be read or written",
    {
      env: (temporary) => {
        write(temporary, "a-file", "not a folder\n");
        return { [faultResultStoreVariable]: unwritableStore(temporary) };
      },
      notes: (temporary) => [
        `Could not read the Fault result store at ${unwritableStore(temporary)} (`,
        `Could not write the Fault result store at ${unwritableStore(temporary)} (`,
      ],
    },
  ],
];

describe("a replay with no usable Fault result store", () => {
  test.each(noStoreCases)(
    "FL.none %s replays every selected fault, says why once and exits by its verdicts",
    async (_name, { env, notes }) => {
      const { root, id } = await repositoryWithFault({
        again: "^L\\.refuses ",
      });
      const temporary = folder("fault-result-store-location-");
      const given = env(temporary);
      const expected = notes(temporary);
      const ids = ["--id", id, "--id", "again"];

      for (const round of ["first", "second"]) {
        const run = await faultReplay(root, ids, { env: given });
        expect({ round, verdicts: verdicts(run.lines) }).toEqual({
          round,
          verdicts: [`KILLED ${id}`, "KILLED again"],
        });
        const printed = storeNotes(run);
        expect(printed.count).toBe(expected.length);
        for (const note of expected) expect(printed.times(note)).toBe(1);
        expect(run.exit).toBe(0);
        expectNoLeftovers(root, run.temporary);
      }
      expect(existsSync(join(root, "relative"))).toBe(false);
      expect(cacheEntries(root)).toEqual([]);
    },
    timeout,
  );

  test(
    "FL.none set to a folder that can be read but not written replays every selected fault, says why once and exits by its verdicts",
    async () => {
      const { root, id } = await repositoryWithFault({
        again: "^L\\.refuses ",
      });
      const store = join(folder("fault-result-store-read-only-"), "store");
      const env = { [faultResultStoreVariable]: store };
      const ids = ["--id", id, "--id", "again"];
      const seeded = await faultReplay(root, ids, { env });
      expect(verdicts(seeded.lines)).toEqual([`KILLED ${id}`, "KILLED again"]);
      const entries = readdirSync(store);
      expect(entries).toHaveLength(2);
      const note = `The Fault result store at ${store} cannot be written (`;
      try {
        for (const entry of entries) chmodSync(join(store, entry), 0o444);
        chmodSync(store, 0o555);
        for (const round of ["first", "second"]) {
          const run = await faultReplay(root, ids, { env });
          expect({ round, verdicts: verdicts(run.lines) }).toEqual({
            round,
            verdicts: [`KILLED ${id}`, "KILLED again"],
          });
          const printed = storeNotes(run);
          expect(printed.count).toBe(1);
          expect(printed.times(note)).toBe(1);
          expect(run.exit).toBe(0);
          expectNoLeftovers(root, run.temporary);
        }
      } finally {
        chmodSync(store, 0o755);
      }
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
      expect(storeNotes(run).count).toBe(0);
    },
    timeout,
  );
});
