import { expect, test } from "bun:test";
import { CliError } from "../../../src/shared/cli-error.ts";
import {
  templateUpgradeCheckLimitRefusal,
  templateUpgradeCheckLimitSeconds,
} from "../../../src/template-upgrade/template-upgrade.ts";

test("every check limit the reader accepts is the one the refusal names, and every other value is refused", () => {
  const largestWholeSecondAMillisecondTimerHolds = 2_147_483;
  const largest = largestWholeSecondAMillisecondTimerHolds;
  let seed = 226;
  const next = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed;
  };
  const accepted: number[] = [1, 2, largest - 1, largest];
  const refused: unknown[] = [0, -1, largest + 1, 1.5, "60", null, true, []];
  for (let index = 0; index < 200; index += 1) {
    const whole = (next() % largest) + 1;
    accepted.push(whole);
    refused.push(-whole, whole + 0.25, String(whole), largest + whole);
  }
  const fieldsWith = (value: unknown) =>
    new Map<string, unknown>([
      ["templateUpgrade", { checkTimeoutSeconds: value }],
    ]);
  for (const seconds of accepted) {
    expect(templateUpgradeCheckLimitSeconds(fieldsWith(seconds))).toBe(seconds);
    expect(templateUpgradeCheckLimitRefusal("bun run check", seconds)).toBe(
      `bun run check did not finish within ${seconds} ${seconds === 1 ? "second" : "seconds"}, the check limit templateUpgrade.checkTimeoutSeconds sets in the repository's committed package.json`,
    );
  }
  for (const value of refused) {
    let refusal: unknown;
    try {
      templateUpgradeCheckLimitSeconds(fieldsWith(value));
    } catch (error) {
      refusal = error;
    }
    expect(refusal, JSON.stringify(value)).toBeInstanceOf(CliError);
    expect(refusal, JSON.stringify(value)).toMatchObject({
      code: "check_limit_invalid",
    });
  }
});
