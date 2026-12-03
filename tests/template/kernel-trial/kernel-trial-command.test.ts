import { describe, expect, test } from "bun:test";
import { existsSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  git,
  gitEnv,
  gitOutput,
  inherited,
} from "../../support/git-fixture.ts";
import {
  absentCommit,
  commitOn,
  kernelClone,
  moveBranch,
  siblingKernel,
  trialBase,
} from "../../support/kernel-sibling.ts";
import {
  kernelTrials,
  trialTimeout,
} from "../../support/kernel-trial-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { templateCopy } from "../../support/template-copy.ts";

const folder = ownedFolders();
const { trialEnv } = kernelTrials();

function templateCopyWithModules(prefix: string): string {
  const copy = templateCopy(folder(prefix));
  if (!existsSync(join(copy, "node_modules"))) {
    symlinkSync(join(ROOT, "node_modules"), join(copy, "node_modules"));
    writeFileSync(join(copy, ".git", "info", "exclude"), "node_modules\n");
  }
  return copy;
}

function runKernelTrial(copy: string, args: readonly string[], bound?: number) {
  return spawnBounded(
    [process.execPath, join(copy, "src/cli.ts"), "kernel-trial", ...args],
    {
      cwd: copy,
      env: { ...inherited(), ...gitEnv, ...trialEnv() },
      processGroup: true,
      ...(bound === undefined ? {} : { boundMilliseconds: bound }),
    },
  );
}

describe("the kernel trial command", () => {
  test(
    "with no commit exits 2 with a usage refusal",
    async () => {
      const copy = templateCopyWithModules("kernel-trial-command-");
      const run = await runKernelTrial(copy, ["--json"]);
      expect(run.exit).toBe(2);
      expect(run.stderr).toBe("");
      expect(JSON.parse(run.stdout)).toMatchObject({
        result: {
          causeCode: "USAGE_INVALID_INVOCATION",
          failureClass: "usage",
        },
      });
    },
    processWatchdog(1),
  );

  test(
    "refuses a commit the kernel repository does not hold with exit 3 and a Repair",
    async () => {
      const copy = templateCopyWithModules("kernel-trial-command-");
      const run = await runKernelTrial(copy, [
        absentCommit,
        "--kernel",
        siblingKernel(),
        "--json",
      ]);
      expect(run.exit).toBe(3);
      expect(run.stderr).toBe("");
      expect(JSON.parse(run.stdout)).toMatchObject({
        result: {
          commandIdentity: "bun-typescript-template.kernel-trial",
          causeCode: "DOMAIN_PIN_KERNEL_COMMIT_MISSING",
          outcome: "refused",
        },
      });
    },
    processWatchdog(1),
  );

  test(
    "fails a commit the kernel pin's remote does not serve at its install, and exits 3 with DOMAIN_PIN_TRIAL_FAILED",
    async () => {
      const repository = kernelClone(
        folder("kernel-trial-command-kernel-"),
        trialBase,
      );
      const unpushed = commitOn(repository, [trialBase], "not pushed");
      moveBranch(repository, "main", unpushed);
      expect(git(repository, "cat-file", "-t", unpushed)).toBe("commit");
      const copy = templateCopyWithModules("kernel-trial-command-");
      const run = await runKernelTrial(
        copy,
        [unpushed, "--kernel", repository],
        trialTimeout(1) - 10_000,
      );
      expect({ exit: run.exit, stdout: run.stdout }).toEqual({
        exit: 3,
        stdout: "",
      });
      expect(run.stderr).toContain("The kernel trial's install in ");
      expect(run.stderr).toContain(
        `error: GET https://codeload.github.com/nathanvale/agent-cli-kernel/legacy.tar.gz/${unpushed} - 404`,
      );
    },
    trialTimeout(1),
  );

  test(
    "passes a kernel commit installed from the kernel pin's remote, and changes nothing in the template",
    async () => {
      const copy = templateCopyWithModules("kernel-trial-command-");
      const run = await runKernelTrial(
        copy,
        [trialBase, "--kernel", siblingKernel()],
        trialTimeout(1) - 10_000,
      );
      expect(run.exit).toBe(0);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain(`Kernel trial passed: ${trialBase}.`);
      expect(
        gitOutput(copy, "status", "--porcelain", "--untracked-files=all"),
      ).toBe("");
    },
    trialTimeout(1),
  );
});
