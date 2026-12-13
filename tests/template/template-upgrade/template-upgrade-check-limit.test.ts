import { expect, test } from "bun:test";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../../../src/shared/cli-error.ts";
import {
  templateUpgradeCheckLimitRefusal,
  templateUpgradeCheckLimitSeconds,
} from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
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

async function upgradeFixture(name: string, bunScript: string) {
  const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
  const targetCommit = commitTemplateLintChange(templateClone);
  const repo = await bootstrapGeneratedRepository(
    folder,
    templateClone,
    baseCommit,
    name,
  );
  const { env } = writeScriptedBun(folder, `${name}-bun-`, bunScript);
  return { templateClone, targetCommit, repo, env };
}

test(
  "a bun install stopped by its own limit keeps the generic repair and is not a check limit time out",
  async () => {
    const { templateClone, targetCommit, repo, env } = await upgradeFixture(
      "install-limit-app",
      `#!/bin/sh
if [ "$1" = "install" ]; then exec sleep 5; fi
exit 0
`,
    );
    const apply = (format: readonly string[]) =>
      invokeTemplateUpgradeMain(
        captureStream(process.stdout),
        captureStream(process.stderr),
        ["apply", "--repository", repo, "--to", targetCommit, ...format],
        { templateRoot: templateClone, env, installLimitMilliseconds: 200 },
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
  processWatchdog(3),
);

test(
  "the package.json path the check limit repair names is one shell word when the repository path holds a space",
  async () => {
    const fixture = await upgradeFixture(
      "check-limit-app",
      `#!/bin/sh
if [ "$1" = "run" ] && [ "$2" = "check" ]; then exec sleep 5; fi
exit 0
`,
    );
    const repo = join(folder("check limit "), "my app");
    renameSync(fixture.repo, repo);
    const packagePath = join(repo, "package.json");
    const manifest: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
    writeFileSync(
      packagePath,
      `${JSON.stringify({ ...Object(manifest), templateUpgrade: { checkTimeoutSeconds: 1 } }, null, 2)}\n`,
    );
    git(repo, "commit", "--quiet", "-am", "set the check limit to 1 second");
    const run = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      ["apply", "--repository", repo, "--to", fixture.targetCommit],
      { templateRoot: fixture.templateClone, env: fixture.env },
    );
    expect(run.exitCode, `${run.stderr}${run.stdout}`).toBe(1);
    const named =
      /raise templateUpgrade\.checkTimeoutSeconds in (.+) and commit it/u.exec(
        run.stdout,
      )?.[1];
    expect(named, run.stdout).toBeDefined();
    const shell = await spawnBounded(["sh", "-c", `test -f ${named}`]);
    expect(shell.exit, `${run.stdout}\n${shell.stderr}`).toBe(0);
  },
  processWatchdog(3),
);
