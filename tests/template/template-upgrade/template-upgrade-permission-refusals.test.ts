import { expect, test } from "bun:test";
import { chmodSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { spawnRefusalOf } from "../../../src/shared/permission-refusal.ts";
import { ownedFolders, writeExecutable } from "../../support/fixture-files.ts";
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
import { trialBase } from "../../support/kernel-sibling.ts";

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
  const before = statSync(path).mode;
  chmodSync(path, mode);
  try {
    await run();
  } finally {
    chmodSync(path, before);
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
  "plan that cannot write the git folder refuses as permission_refused, not worktree_create_failed, when git speaks German [skip: root ignores file modes]",
  async () => {
    const { templateClone, targetCommit, repository } = await upgradeFixture();
    const gitFolder = join(repository, ".git");
    const programs = realpathSync(folder("permission-git-"));
    writeExecutable(
      programs,
      "git",
      `case "$LC_ALL $*" in
  C*) ;;
  *"worktree add"*) echo "fatal: konnte '.git/worktrees/plan-worktree' nicht erstellen: Keine Berechtigung" >&2; exit 128 ;;
esac
exec ${JSON.stringify(Bun.which("git") ?? "git")} "$@"`,
    );
    const env = templateUpgradeEnv();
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
        env: {
          ...env,
          LANG: "de_DE.UTF-8",
          LC_ALL: "de_DE.UTF-8",
          PATH: `${programs}${delimiter}${process.env.PATH ?? ""}`,
        },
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

test.skipIf(runsAsRoot)(
  "plan whose template git config it cannot read asks for read access, not read and write [skip: root ignores file modes]",
  async () => {
    const templateClone = realpathSync(
      cloneTemplateAtHead(folder).templateClone,
    );
    const repository = realpathSync(folder("permission-stamped-"));
    initRepository(repository);
    const stamp = {
      name: "permission-app",
      templateRevision: git(templateClone, "rev-parse", "HEAD"),
      templateDirty: false,
      sourcePacket: "/abs/packet",
    };
    const manifest = {
      name: "permission-app",
      dependencies: {
        "agent-cli-kernel": `github:nathanvale/agent-cli-kernel#${trialBase}`,
      },
    };
    commitIn(repository, "initial", {
      ".template.json": `${JSON.stringify(stamp, null, 2)}\n`,
      "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
    });
    const config = join(templateClone, ".git", "config");
    await withMode(config, 0o000, () =>
      expectPermissionRefusal({
        argv: ["plan", "--repository", repository, "--json"],
        templateRoot: templateClone,
        env: templateUpgradeEnv(),
        refusedPath: config,
        grant: "grant read access to",
      }),
    );
  },
);

test("a refused spawn whose error names no path only asks to rerun outside the sandbox", () => {
  const refused = Object.assign(
    new Error("EPERM: operation not permitted, posix_spawn"),
    { code: "EPERM", syscall: "posix_spawn" },
  );
  const refusal = spawnRefusalOf(refused);
  expect({
    code: refusal?.code,
    message: refusal?.message,
    repair: refusal?.repair,
  }).toEqual({
    code: "permission_refused",
    message:
      "spawn: refused permission: EPERM: operation not permitted, posix_spawn",
    repair: "rerun outside the sandbox",
  });
});

test.skipIf(runsAsRoot)(
  "apply whose template tree listing git refuses asks for read access, not read and write [skip: root ignores file modes]",
  async () => {
    const { templateClone, targetCommit, repository } = await upgradeFixture();
    const programs = realpathSync(folder("permission-git-"));
    writeExecutable(
      programs,
      "git",
      `case "$*" in
  *"ls-tree -r --name-only"*) echo "fatal: unable to open '.git/objects/pack': Permission denied" >&2; exit 128 ;;
esac
exec ${JSON.stringify(Bun.which("git") ?? "git")} "$@"`,
    );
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
      refusedPath: join(templateClone, ".git", "objects", "pack"),
      grant: "grant read access to",
    });
  },
  processWatchdog(4),
);
