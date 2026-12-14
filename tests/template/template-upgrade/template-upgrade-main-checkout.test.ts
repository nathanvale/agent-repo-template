import { expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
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
  "upgrade apply accepts the main checkout, refuses a linked worktree naming the main checkout, and preserves non-git refusals",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "linked-worktree-repo",
    );
    const realMainCheckout = realpathSync(repository);
    const linkedWorktree = join(folder("linked-worktree-copy-"), "wt");
    git(
      repository,
      "worktree",
      "add",
      "--quiet",
      "-b",
      "linked-branch",
      linkedWorktree,
      "HEAD",
    );

    const env = templateUpgradeEnv();
    const mainStdout = captureStream(process.stdout);
    const mainStderr = captureStream(process.stderr);
    const mainRun = await invokeTemplateUpgradeMain(
      mainStdout,
      mainStderr,
      [
        "apply",
        "--repository",
        repository,
        "--to",
        baseCommit,
        "--no-check",
        "--json",
      ],
      { templateRoot: templateClone, env },
    );
    expect(mainRun.exitCode, `${mainRun.stderr}${mainRun.stdout}`).toBe(0);

    const linkedStdout = captureStream(process.stdout);
    const linkedStderr = captureStream(process.stderr);
    const linkedRun = await invokeTemplateUpgradeMain(
      linkedStdout,
      linkedStderr,
      [
        "apply",
        "--repository",
        linkedWorktree,
        "--to",
        baseCommit,
        "--no-check",
        "--json",
      ],
      { templateRoot: templateClone, env },
    );
    expect(linkedRun.exitCode, `${linkedRun.stderr}${linkedRun.stdout}`).toBe(
      2,
    );
    const linkedError = JSON.parse(linkedRun.stderr) as {
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly repair: string;
      };
    };
    expect(linkedError.error.code, linkedRun.stderr).toBe(
      "repository_is_linked_worktree",
    );
    expect(linkedError.error.repair).toContain(realMainCheckout);
    expect(existsSync(join(linkedWorktree, ".worktrees"))).toBe(false);

    const nonGit = folder("not-a-git-repo-");
    const nonGitStdout = captureStream(process.stdout);
    const nonGitStderr = captureStream(process.stderr);
    const nonGitRun = await invokeTemplateUpgradeMain(
      nonGitStdout,
      nonGitStderr,
      [
        "apply",
        "--repository",
        nonGit,
        "--to",
        baseCommit,
        "--no-check",
        "--json",
      ],
      { templateRoot: templateClone, env },
    );
    expect(nonGitRun.exitCode, `${nonGitRun.stderr}${nonGitRun.stdout}`).toBe(
      2,
    );
    const nonGitError = JSON.parse(nonGitRun.stderr) as {
      readonly error: { readonly code: string };
    };
    expect(nonGitError.error.code, nonGitRun.stderr).toBe("not_git_repository");
  },
  processWatchdog(6),
);
