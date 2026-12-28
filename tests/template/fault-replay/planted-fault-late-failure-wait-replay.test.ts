import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { lateFailureWaitOffVariable } from "../../../scripts/test-run.ts";
import {
  createPlantedFaultFixture,
  type Planted,
  replayVerdict,
} from "../../support/planted-fault-in-process-fixture.ts";

const { folder, isolated, planted } = createPlantedFaultFixture();

function seeingTests(seen: string): string {
  return `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { limit } from "../src/limit.ts";

test("L.refuses NaN", () => {
  const raw = process.env.${lateFailureWaitOffVariable};
  const [token = "", path = ""] = (raw ?? "").split(":");
  const live = existsSync(path) && readFileSync(path, "utf8") === token;
  appendFileSync(${JSON.stringify(seen)}, (raw ?? "<unset>") + "|" + live + "\\n");
  expect(() => limit(Number.NaN)).toThrow("limit must be a number");
});
`;
}

function seeingFault(): Planted & { readonly seen: string } {
  const seen = join(folder("late-wait-seen-"), "seen.log");
  return { ...planted({ tests: seeingTests(seen) }), seen };
}

function seenLines(seen: string): readonly string[] {
  return readFileSync(seen, "utf8").trim().split("\n");
}

test("fault replay hands each test run a live lease that turns the late failure wait off, and deletes it after the replay", async () => {
  const subject = seeingFault();

  const run = await isolated(() => replayVerdict(subject.root, subject.fault));

  expect(run.result.kind).toBe("KILLED");
  expect(run.leftovers).toEqual([]);
  const lines = seenLines(subject.seen);
  expect(lines).toHaveLength(2);
  for (const line of lines) {
    const [raw = "", live] = line.split("|");
    const [token = "", path = ""] = raw.split(":");
    expect(token).toMatch(/^[0-9a-f]{32}$/);
    expect(isAbsolute(path)).toBe(true);
    expect(live).toBe("true");
    expect(existsSync(path)).toBe(false);
  }
}, 60_000);

test("fault replay keeps the late failure wait on for a keepLateFailureWait fault, even with the variable already set around it", async () => {
  const subject = seeingFault();
  const before = process.env[lateFailureWaitOffVariable];
  process.env[lateFailureWaitOffVariable] =
    "0123456789abcdef0123456789abcdef:/made/up.lease";
  try {
    const run = await isolated(() =>
      replayVerdict(subject.root, {
        ...subject.fault,
        keepLateFailureWait: true,
      }),
    );
    expect(run.result.kind).toBe("KILLED");
  } finally {
    if (before === undefined) delete process.env[lateFailureWaitOffVariable];
    else process.env[lateFailureWaitOffVariable] = before;
  }
  expect(seenLines(subject.seen)).toEqual(["<unset>|false", "<unset>|false"]);
}, 60_000);
