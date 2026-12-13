import { expect, test } from "bun:test";
import { CliError } from "../../../src/shared/cli-error.ts";
import {
  templateUpgradeCheckLimitRefusal,
  templateUpgradeCheckLimitSeconds,
} from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateLintChange,
  invokeTemplateUpgradeMain,
  writeScriptedBun,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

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

const fixedInstallLimitSeconds = 120;

test(
  "a bun install stopped by its own fixed limit keeps the generic repair and is not reported as a check limit time out",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitTemplateLintChange(templateClone);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "install-limit-app",
    );
    const { env } = writeScriptedBun(
      folder,
      "scripted-bun-install-limit-",
      `#!/bin/sh
echo "$*" >> __LEDGER__
if [ "$1" = "install" ]; then
  exec sleep ${fixedInstallLimitSeconds + 30}
fi
exit 0
`,
    );
    const apply = (format: readonly string[]) =>
      invokeTemplateUpgradeMain(
        captureStream(process.stdout),
        captureStream(process.stderr),
        ["apply", "--repository", repo, "--to", targetCommit, ...format],
        { templateRoot: templateClone, env },
      );
    const jsonRun = await apply(["--json"]);
    expect(jsonRun.exitCode, `${jsonRun.stderr}${jsonRun.stdout}`).toBe(1);
    const result: unknown = JSON.parse(jsonRun.stdout);
    expect(result).toMatchObject({
      status: "check-failed",
      failedStep: "bun install",
    });
    expect(result).not.toHaveProperty("checkTimedOut");
    const textRun = await apply([]);
    expect(textRun.exitCode, `${textRun.stderr}${textRun.stdout}`).toBe(1);
    expect(textRun.stdout).toEndWith(
      `Repair the failure in that worktree, then rerun the same upgrade apply command.\nTo save any edits in this locked worktree and remove it instead of resuming, run:\n  bun run upgrade recover --repository ${repo} --to ${targetCommit.slice(0, 7)}\n`,
    );
  },
  2 * fixedInstallLimitSeconds * 1000 + processWatchdog(4),
);
