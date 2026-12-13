import { expect, test } from "bun:test";
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateUpgradeChanges,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";
import { parseRefusal } from "../../support/template-upgrade-recover-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const runsAsRoot = process.getuid?.() === 0;

interface PermissionRun {
  readonly argv: readonly string[];
  readonly templateRoot: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly refusedPath: string;
  readonly grant: string;
}

async function expectPermissionRefusal(run: PermissionRun): Promise<void> {
  const result = await invokeTemplateUpgradeMain(
    captureStream(process.stdout),
    captureStream(process.stderr),
    run.argv,
    run,
  );
  expect(result.exitCode, result.stderr).toBe(1);
  const { error } = parseRefusal(result.stderr);
  expect(error.code, error.message).toBe("permission_refused");
  expect(error.message).toContain(run.refusedPath);
  expect(error.repair).toBe(
    `rerun outside the sandbox, or ${run.grant} ${run.refusedPath}, then rerun`,
  );
  expect(error.retrySafe).toBe(false);
}

async function withMode(
  path: string,
  mode: number,
  run: () => Promise<void>,
): Promise<void> {
  chmodSync(path, mode);
  try {
    await run();
  } finally {
    chmodSync(path, 0o755);
  }
}

test.skipIf(runsAsRoot)(
  "plan on a linked worktree whose gitdir it cannot read refuses as permission_refused, not not_git_repository [skip: root ignores file modes]",
  async () => {
    const repository = realpathSync(folder("permission-repo-"));
    initRepository(repository);
    commitIn(repository, "initial", {});
    const linked = join(repository, ".worktrees", "linked");
    git(repository, "worktree", "add", "--quiet", "--detach", linked);
    const gitdir = join(repository, ".git", "worktrees", "linked");
    await withMode(gitdir, 0o000, () =>
      expectPermissionRefusal({
        argv: ["plan", "--repository", linked, "--json"],
        templateRoot: repository,
        env: templateUpgradeEnv(),
        refusedPath: gitdir,
        grant: "grant read access to",
      }),
    );
  },
);

async function upgradeFixture() {
  const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
  const targetCommit = commitTemplateUpgradeChanges(templateClone);
  const repository = realpathSync(
    await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "permission-app",
    ),
  );
  return { templateClone, targetCommit, repository };
}

test.skipIf(runsAsRoot)(
  "plan that cannot write the git folder refuses as permission_refused, not worktree_create_failed [skip: root ignores file modes]",
  async () => {
    const { templateClone, targetCommit, repository } = await upgradeFixture();
    const gitFolder = join(repository, ".git");
    await withMode(gitFolder, 0o555, () =>
      expectPermissionRefusal({
        argv: [
          "plan",
          "--repository",
          repository,
          "--to",
          targetCommit,
          "--json",
        ],
        templateRoot: templateClone,
        env: templateUpgradeEnv(),
        refusedPath: join(gitFolder, "worktrees", "plan-worktree"),
        grant: "grant read and write access to",
      }),
    );
  },
  processWatchdog(4),
);

test.skipIf(runsAsRoot)(
  "apply that cannot run bun refuses as permission_refused, not runtime_failure [skip: root ignores file modes]",
  async () => {
    const { templateClone, targetCommit, repository } = await upgradeFixture();
    const programs = realpathSync(folder("permission-bin-"));
    const lockedShell = join(programs, "locked-sh");
    writeFileSync(lockedShell, "#!/bin/sh\n", { mode: 0o644 });
    const bun = join(programs, "bun");
    writeFileSync(bun, `#!${lockedShell}\n`, { mode: 0o755 });
    await expectPermissionRefusal({
      argv: [
        "apply",
        "--repository",
        repository,
        "--to",
        targetCommit,
        "--json",
      ],
      templateRoot: templateClone,
      env: {
        ...templateUpgradeEnv(),
        PATH: `${programs}${delimiter}${process.env.PATH ?? ""}`,
      },
      refusedPath: bun,
      grant: "allow this process to run",
    });
  },
  processWatchdog(4),
);
