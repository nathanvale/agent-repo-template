import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  faultResultStoreVariable,
  rememberedLine,
  storeEntries,
} from "../../support/fault-result-store-fixture.ts";
import {
  createPlantedFaultFixture,
  expectNoLeftovers,
  timeout,
  verdicts,
} from "../../support/planted-fault-fixture.ts";

const { faultReplay, folder, repositoryWithFault } =
  createPlantedFaultFixture();

const edited =
  (field: string, value: unknown) =>
  (text: string): string =>
    `${JSON.stringify({ ...JSON.parse(text), [field]: value })}\n`;

const untrustedEntries: readonly (readonly [
  name: string,
  tamper: (text: string) => string,
  reason: string,
])[] = [
  [
    "an unparseable entry",
    () => "not json\n",
    "it does not parse as a JSON object",
  ],
  ["a JSON array entry", () => "[]\n", "it does not parse as a JSON object"],
  [
    "a truncated entry",
    (text) => text.slice(0, Math.floor(text.length / 2)),
    "it does not parse as a JSON object",
  ],
  [
    "an entry for another key",
    edited("key", "0".repeat(64)),
    "it names another Fault key",
  ],
  [
    "an entry for another fault",
    edited("id", "another"),
    "it names another planted fault",
  ],
  [
    "an entry whose verdict is not KILLED",
    edited("verdict", "SURVIVED"),
    "its verdict is not KILLED",
  ],
  ["an entry with no time", edited("time", undefined), "it has no time"],
];

describe("an untrusted Fault result store entry", () => {
  test.each(untrustedEntries)(
    "FT.untrusted %s is reported, and the fault replays and rewrites it",
    async (_name, tamper, reason) => {
      const { root, id } = await repositoryWithFault({});
      const store = join(folder("fault-result-store-trust-"), "store");
      const env = { [faultResultStoreVariable]: store };
      await faultReplay(root, [id], { env });
      const [before] = storeEntries(store);
      if (before === undefined)
        throw new Error("The first replay stored no entry.");
      const file = join(store, `${before.key}.json`);
      writeFileSync(file, tamper(readFileSync(file, "utf8")));

      const again = await faultReplay(root, [id], { env });
      expect(verdicts(again.lines)).toEqual([`KILLED ${id}`]);
      const output = again.lines.join("\n");
      expect(output).not.toContain(rememberedLine(1));
      expect(output).toContain(
        `The Fault result store entry ${file} for ${id} is not trusted (${reason}), so ${id} was replayed.`,
      );
      expect(again.exit).toBe(0);
      const [after, ...others] = storeEntries(store);
      expect(others).toEqual([]);
      expect(after).toMatchObject({ key: before.key, id, verdict: "KILLED" });
      expect(after?.time).not.toBe(before.time);
      expectNoLeftovers(root, again.temporary);
    },
    timeout,
  );
});
