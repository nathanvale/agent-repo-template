import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../../../src/shared/cli-error.ts";
import { formatApply } from "../../../src/template-upgrade/format-report.ts";
import { checkTimedOutField } from "../../../src/template-upgrade/gates/check-limit-steps.ts";
import { checkTimeoutMessage } from "../../../src/template-upgrade/inputs.ts";
import {
  templateUpgradeCheckLimitRefusal,
  templateUpgradeCheckLimitSeconds,
} from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();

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

const repository = "/work/app";
const targetCommit = "0123456789abcdef0123456789abcdef01234567";

function timedOutRunText(
  failedStep: "bun install" | "biome format --write" | "bun run check",
) {
  const result = {
    schemaVersion: 1 as const,
    action: "apply" as const,
    status: "check-failed" as const,
    baseCommit: "fedcba9876543210fedcba9876543210fedcba98",
    targetCommit,
    branch: "template-upgrade-0123456",
    worktree: `${repository}/.worktrees/template-upgrade-0123456`,
    rows: [],
    conflicts: [],
    dependencyChanges: [],
    templateCopyChanges: [],
    changesets: [],
    steps: [],
    failedStep,
    checkCommandOutput: `${failedStep} did not finish in time`,
    ...checkTimedOutField(failedStep, true),
  };
  return { result, text: formatApply(result, repository) };
}

const genericRepair = `Repair the failure in that worktree, then rerun the same upgrade apply command.
To save any edits in this locked worktree and remove it instead of resuming, run:
  bun run upgrade recover --repository ${repository} --to 0123456
`;

test("a timed out bun install or JSON format step keeps the generic repair and is not a check limit time out", () => {
  for (const failedStep of ["bun install", "biome format --write"] as const) {
    const { result, text } = timedOutRunText(failedStep);
    expect(result, failedStep).not.toHaveProperty("checkTimedOut");
    expect(text, failedStep).toEndWith(
      `${failedStep} did not finish in time\n${genericRepair}`,
    );
  }
  const check = timedOutRunText("bun run check");
  expect(check.result).toHaveProperty("checkTimedOut", true);
  expect(check.text).toEndWith("bun run check did not finish in time\n");
});

test("the package.json path the check limit repair names is one shell word when the repository path holds a space", async () => {
  const repositoryWithSpace = join(folder("check-limit-"), "my app");
  mkdirSync(repositoryWithSpace);
  writeFileSync(join(repositoryWithSpace, "package.json"), "{}\n");
  const message = checkTimeoutMessage("bun run check", {
    repository: repositoryWithSpace,
    targetCommit,
    checkLimitSeconds: 60,
  });
  const named =
    /raise templateUpgrade\.checkTimeoutSeconds in (.+) and commit it/u.exec(
      message,
    )?.[1];
  expect(named, message).toBeDefined();
  const run = await spawnBounded(["sh", "-c", `test -f ${named}`]);
  expect(run.exit, `${message}\n${run.stderr}`).toBe(0);
});
