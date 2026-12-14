import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  findFailedBranchReport,
  formatFailedBranchReport,
} from "../../../src/shared/failed-branch-report.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

test(
  "failed-attempt branch report lists older failed branches with 0 or 1+ unique commits, skips same or later targets, reports unknown on unreadable rev-list, and deletes no branch",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    commitIn(templateClone, "fixture earlier target", {
      "generated-repository/settings/docs/earlier.md": "# Earlier\n",
    });
    const earlierTarget = git(templateClone, "rev-parse", "HEAD");
    commitIn(templateClone, "fixture current target", {
      "generated-repository/settings/docs/current.md": "# Current\n",
    });
    const currentTarget = git(templateClone, "rev-parse", "HEAD");
    commitIn(templateClone, "fixture later target", {
      "generated-repository/settings/docs/later.md": "# Later\n",
    });
    const laterTarget = git(templateClone, "rev-parse", "HEAD");

    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      currentTarget,
      "failed-branch-report-repo",
    );

    const zeroBranch = `template-upgrade/${earlierTarget.slice(0, 7)}-failed-1`;
    const uniqueBranch = `template-upgrade/${earlierTarget.slice(0, 7)}-failed-2`;
    const sameTargetBranch = `template-upgrade/${currentTarget.slice(0, 7)}-failed-1`;
    const laterTargetBranch = `template-upgrade/${laterTarget.slice(0, 7)}-failed-1`;

    git(repository, "branch", zeroBranch, "HEAD");
    git(repository, "checkout", "--quiet", "-b", uniqueBranch);
    writeFileSync(join(repository, "docs/wip.md"), "# WIP\n");
    git(repository, "add", "--", "docs/wip.md");
    git(repository, "commit", "--quiet", "-m", "wip edit 1");
    writeFileSync(join(repository, "docs/wip.md"), "# WIP 2\n");
    git(repository, "add", "--", "docs/wip.md");
    git(repository, "commit", "--quiet", "-m", "wip edit 2");
    git(repository, "checkout", "--quiet", "main");
    git(repository, "branch", sameTargetBranch, "HEAD");
    git(repository, "branch", laterTargetBranch, "HEAD");

    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const planned = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repository, "--to", currentTarget],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect(planned.exitCode, `${planned.stderr}${planned.stdout}`).toBe(0);
    expect(planned.stdout).toContain(`${zeroBranch} (0 unique commits)`);
    expect(planned.stdout).toContain(`${uniqueBranch} (2 unique commits)`);
    expect(planned.stdout).toContain(`log HEAD..`);
    expect(planned.stdout).toContain(`branch -d`);
    expect(planned.stdout).not.toContain(sameTargetBranch);
    expect(planned.stdout).not.toContain(laterTargetBranch);

    const jsonStdout = captureStream(process.stdout);
    const jsonStderr = captureStream(process.stderr);
    const applied = await invokeTemplateUpgradeMain(
      jsonStdout,
      jsonStderr,
      [
        "apply",
        "--repository",
        repository,
        "--to",
        currentTarget,
        "--no-check",
        "--json",
      ],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect(applied.exitCode, `${applied.stderr}${applied.stdout}`).toBe(0);
    const parsedApply = JSON.parse(applied.stdout) as {
      readonly failedBranches?: {
        readonly total: number;
        readonly branches: readonly {
          readonly branch: string;
          readonly targetPrefix: string;
          readonly uniqueCommits:
            | { readonly kind: "counted"; readonly count: number }
            | { readonly kind: "unknown"; readonly reason: string };
        }[];
      };
    };
    expect(parsedApply.failedBranches?.total).toBe(2);
    expect(parsedApply.failedBranches?.branches).toEqual([
      {
        branch: zeroBranch,
        targetPrefix: earlierTarget.slice(0, 7),
        uniqueCommits: { kind: "counted", count: 0 },
      },
      {
        branch: uniqueBranch,
        targetPrefix: earlierTarget.slice(0, 7),
        uniqueCommits: { kind: "counted", count: 2 },
      },
    ]);

    const unreadableReport = findFailedBranchReport({
      repository,
      sourceRepository: templateClone,
      targetCommit: currentTarget,
      branchPrefix: "template-upgrade/",
      runGit: (_cwd, args) => {
        if (args[0] === "for-each-ref") {
          return { ok: true, stdout: `${uniqueBranch}\n`, stderr: "" };
        }
        if (args[0] === "merge-base") {
          return { ok: true, stdout: "", stderr: "" };
        }
        return { ok: false, stdout: "", stderr: "fatal: corrupt object" };
      },
    });
    expect(unreadableReport.branches).toEqual([
      {
        branch: uniqueBranch,
        targetPrefix: earlierTarget.slice(0, 7),
        uniqueCommits: { kind: "unknown", reason: "fatal: corrupt object" },
      },
    ]);
    const formattedUnknown = formatFailedBranchReport({
      repository,
      report: unreadableReport,
    }).join("\n");
    expect(formattedUnknown).toContain("unique commits unknown");
    expect(formattedUnknown).not.toContain("0 unique commits");

    const remainingBranches = git(
      repository,
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads/",
    )
      .split("\n")
      .filter((name) => name !== "");
    expect(remainingBranches).toContain(zeroBranch);
    expect(remainingBranches).toContain(uniqueBranch);
    expect(remainingBranches).toContain(sameTargetBranch);
    expect(remainingBranches).toContain(laterTargetBranch);
  },
  processWatchdog(8),
);
