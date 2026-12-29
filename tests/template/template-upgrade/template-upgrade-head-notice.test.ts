import { expect, test } from "bun:test";
import { resolveTemplateUpgradeInputs } from "../../../src/template-upgrade/inputs.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { trialBase } from "../../support/kernel-sibling.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  applyNoCheckJsonArgs,
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateUpgradeChanges,
  invokeTemplateUpgradeMain,
} from "../../support/template-upgrade-fixture.ts";
import { noInstallEnv } from "../../support/no-install-bun.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const DEFAULT_KERNEL_PIN = `github:nathanvale/agent-cli-kernel#${trialBase}`;

interface UpgradeNoticeJson {
  readonly targetCommit: string;
  readonly templateHeadNotice?: string;
}

function makeStampedRepository(baseCommit: string, name: string): string {
  const repository = folder("upgrade-head-notice-repo-");
  initRepository(repository);
  const stamp = {
    templateRevision: baseCommit,
    sourcePacket: "/abs/packet",
    name,
  };
  const manifest = {
    name,
    dependencies: { "agent-cli-kernel": DEFAULT_KERNEL_PIN },
  };
  commitIn(repository, "initial", {
    ".template.json": `${JSON.stringify(stamp, null, 2)}\n`,
    "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
  });
  return repository;
}

function expectMismatchText(
  run: {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  },
  headCommit: string,
  targetCommit: string,
): void {
  expect(run.exitCode, `${run.stderr}${run.stdout}`).toBe(0);
  expect(run.stdout).toContain(`Target commit: ${targetCommit}`);
  expect(run.stdout).toContain(headCommit);
  expect(run.stdout).toContain("Repair:");
  expect(run.stdout).toContain("planner");
}

function expectMismatchJson(
  run: {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  },
  headCommit: string,
  targetCommit: string,
): void {
  expect(run.exitCode, `${run.stderr}${run.stdout}`).toBe(0);
  const parsed = JSON.parse(run.stdout) as UpgradeNoticeJson;
  expect(parsed.targetCommit).toBe(targetCommit);
  expect(parsed.templateHeadNotice).toContain(headCommit);
  expect(parsed.templateHeadNotice).toContain(targetCommit);
  expect(parsed.templateHeadNotice).toContain("Repair:");
}

test(
  "warns in plan and apply when template checkout HEAD differs from --to target",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "planner-head-demo",
    );
    const olderHead = commitTemplateUpgradeChanges(templateClone);
    const targetCommit = commitIn(templateClone, "target ahead of checkout", {
      "docs/target-ahead.md": "ahead\n",
    }).sha;
    git(templateClone, "update-ref", "refs/remotes/origin/main", targetCommit);
    git(templateClone, "checkout", "--quiet", "--detach", olderHead);

    const runtime = { templateRoot: templateClone, env: noInstallEnv(folder) };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const planText = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit],
      runtime,
    );
    expectMismatchText(planText, olderHead, targetCommit);

    const planJsonRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit, "--json"],
      runtime,
    );
    expectMismatchJson(planJsonRun, olderHead, targetCommit);

    const applyText = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["apply", "--repository", repo, "--to", targetCommit, "--no-check"],
      runtime,
    );
    expectMismatchText(applyText, olderHead, targetCommit);

    const applyJsonRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repo, targetCommit),
      runtime,
    );
    expectMismatchJson(applyJsonRun, olderHead, targetCommit);

    git(templateClone, "checkout", "--quiet", "--detach", targetCommit);
    const atTargetPlan = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit, "--json"],
      runtime,
    );
    expect(
      atTargetPlan.exitCode,
      `${atTargetPlan.stderr}${atTargetPlan.stdout}`,
    ).toBe(0);
    const atTargetJson = JSON.parse(atTargetPlan.stdout) as UpgradeNoticeJson;
    expect(atTargetJson.templateHeadNotice).toBeUndefined();
  },
  processWatchdog(4),
);

test(
  "templateHeadNotice covers every checkout HEAD vs target relationship",
  () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitIn(templateClone, "target commit", {
      "docs/head-notice-target.md": "target\n",
    }).sha;
    const newerCommit = commitIn(templateClone, "newer commit", {
      "docs/head-notice-newer.md": "newer\n",
    }).sha;
    git(templateClone, "checkout", "--quiet", "--detach", baseCommit);
    const divergedCommit = commitIn(templateClone, "diverged commit", {
      "docs/head-notice-diverged.md": "diverged\n",
    }).sha;

    const repo = makeStampedRepository(baseCommit, "head-notice-demo");

    const cases = [
      {
        label: "older HEAD with target SHA",
        checkout: baseCommit,
        originMain: targetCommit,
        targetRef: targetCommit,
        expectedTargetCommit: targetCommit,
        expectedKind: "mismatch" as const,
      },
      {
        label: "older HEAD with origin/main ref",
        checkout: baseCommit,
        originMain: targetCommit,
        targetRef: "origin/main",
        expectedTargetCommit: targetCommit,
        expectedKind: "mismatch" as const,
      },
      {
        label: "newer HEAD than target",
        checkout: newerCommit,
        originMain: newerCommit,
        targetRef: targetCommit,
        expectedTargetCommit: targetCommit,
        expectedKind: "mismatch" as const,
      },
      {
        label: "diverged HEAD from target",
        checkout: divergedCommit,
        originMain: targetCommit,
        targetRef: targetCommit,
        expectedTargetCommit: targetCommit,
        expectedKind: "mismatch" as const,
      },
      {
        label: "HEAD at target and up to date with origin/main",
        checkout: targetCommit,
        originMain: targetCommit,
        targetRef: targetCommit,
        expectedTargetCommit: targetCommit,
        expectedKind: "none" as const,
      },
      {
        label: "HEAD at target and 1 commit behind origin/main",
        checkout: targetCommit,
        originMain: newerCommit,
        targetRef: targetCommit,
        expectedTargetCommit: targetCommit,
        expectedKind: "behind-one" as const,
      },
      {
        label: "HEAD at base and 2 commits behind origin/main",
        checkout: baseCommit,
        originMain: newerCommit,
        targetRef: baseCommit,
        expectedTargetCommit: baseCommit,
        expectedKind: "behind-two" as const,
      },
    ];

    for (const scenario of cases) {
      git(
        templateClone,
        "update-ref",
        "refs/remotes/origin/main",
        scenario.originMain,
      );
      git(templateClone, "checkout", "--quiet", "--detach", scenario.checkout);
      const resolved = resolveTemplateUpgradeInputs({
        templateRoot: templateClone,
        repository: repo,
        targetRef: scenario.targetRef,
        env: gitEnv,
      });
      expect(resolved.targetCommit, scenario.label).toBe(
        scenario.expectedTargetCommit,
      );
      if (scenario.expectedKind === "mismatch") {
        expect(resolved.templateHeadNotice, scenario.label).toContain(
          scenario.checkout,
        );
        expect(resolved.templateHeadNotice, scenario.label).toContain(
          scenario.expectedTargetCommit,
        );
        expect(resolved.templateHeadNotice, scenario.label).toContain(
          "Repair:",
        );
        expect(resolved.templateHeadNotice, scenario.label).not.toContain(
          "behind origin/main",
        );
      } else if (scenario.expectedKind === "none") {
        expect(resolved.templateHeadNotice, scenario.label).toBeUndefined();
      } else if (scenario.expectedKind === "behind-one") {
        expect(resolved.templateHeadNotice, scenario.label).toBe(
          "Warning: template checkout HEAD is 1 commit behind origin/main. Repair: run git pull in the template, or pass --to origin/main.",
        );
      } else {
        expect(resolved.templateHeadNotice, scenario.label).toBe(
          "Warning: template checkout HEAD is 2 commits behind origin/main. Repair: run git pull in the template, or pass --to origin/main.",
        );
      }
    }
  },
  processWatchdog(1),
);
