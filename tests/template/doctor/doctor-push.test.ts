import { describe, expect, test } from "bun:test";
import { cpSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  pushResult,
  readyProject,
  runDoctor,
} from "../../support/doctor-push-fixture.ts";
import {
  ownedFolders,
  write,
  writeExecutable,
} from "../../support/fixture-files.ts";
import { git, gitEnv, initRepository } from "../../support/git-fixture.ts";
import {
  timed,
  whileGitHangs,
  withToolsFirst,
} from "../../support/hung-git.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();

describe("doctor push transport check", () => {
  test(
    "warns on an scp-form SSH origin URL and repairs to HTTPS without the user",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "git@github.com:nathanvale/bun-typescript-template.git",
      );

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain(
        "Repair: git remote set-url --push origin https://github.com/nathanvale/bun-typescript-template.git",
      );
      expect(result.detail).not.toContain("git@");

      git(
        root,
        "remote",
        "set-url",
        "origin",
        "deploy@git.example.org:team/sub/repo.git",
      );
      const customHost = pushResult((await runDoctor(root)).results);

      expect(customHost.status).toBe("WARN");
      expect(customHost.detail).toContain(
        "Repair: git remote set-url --push origin https://git.example.org/team/sub/repo.git",
      );
      expect(customHost.detail).not.toContain("deploy@");
    },
    processWatchdog(1),
  );

  test(
    "warns on an ssh:// origin URL with user and port and drops both in the repair URL",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "ssh://git@git.example.org:2222/team/repo.git",
      );

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain(
        "Repair: git remote set-url --push origin https://git.example.org/team/repo.git",
      );
      expect(result.detail).not.toContain("git@");
      expect(result.detail).not.toContain(":2222");
    },
    processWatchdog(1),
  );

  test(
    "passes on an HTTPS origin URL",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "https://github.com/nathanvale/bun-typescript-template.git",
      );

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toContain("HTTPS");
    },
    processWatchdog(1),
  );

  test(
    "passes when origin pushurl is HTTPS even though fetch url is SSH",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "git@github.com:nathanvale/bun-typescript-template.git",
      );
      git(
        root,
        "remote",
        "set-url",
        "--push",
        "origin",
        "https://github.com/nathanvale/bun-typescript-template.git",
      );

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toContain("HTTPS");
    },
    processWatchdog(1),
  );

  test(
    "warns when origin pushurl is SSH even though fetch url is HTTPS",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "https://github.com/nathanvale/bun-typescript-template.git",
      );
      git(
        root,
        "remote",
        "set-url",
        "--push",
        "origin",
        "git@github.com:nathanvale/bun-typescript-template.git",
      );

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain(
        "Repair: git remote set-url --push origin https://github.com/nathanvale/bun-typescript-template.git",
      );
    },
    processWatchdog(1),
  );

  test(
    "passes when the repository has no origin remote",
    async () => {
      const root = readyProject(folder);
      initRepository(root);

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toBe("no origin push URL to check.");
    },
    processWatchdog(1),
  );

  test(
    "passes when the directory is not a git repository",
    async () => {
      const root = readyProject(folder);

      const report = await runDoctor(root, {
        GIT_CEILING_DIRECTORIES: dirname(root),
      });
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toBe("no origin push URL to check.");
    },
    processWatchdog(1),
  );

  test(
    "fails with a repair when the .git file points at a gitdir that is gone",
    async () => {
      const root = readyProject(folder);
      const gitdir = join(dirname(root), "pruned-worktree-entry");
      write(root, ".git", `gitdir: ${gitdir}\n`);

      const report = await runDoctor(root, {
        GIT_CEILING_DIRECTORIES: dirname(root),
      });
      const result = pushResult(report.results);

      expect(report.ready).toBe(false);
      expect(result).toEqual({
        status: "FAIL",
        check: "push",
        detail: `.git points at gitdir ${gitdir}, which git cannot open as a repository. Repair: if the main checkout moved, run git -C <main checkout> worktree repair ${root}; if its worktree entry was pruned, recreate this worktree with git worktree add.`,
      });
    },
    processWatchdog(1),
  );

  test(
    "fails the same way when git 2.56 says the gitfile does not point to a valid repository",
    async () => {
      const root = readyProject(folder);
      const gitdir = join(dirname(root), "pruned-worktree-entry");
      write(root, ".git", `gitdir: ${gitdir}\n`);
      const tools = folder("doctor-push-gitfile-message-git-");
      writeExecutable(
        tools,
        "git",
        'echo "fatal: gitfile does not point to a valid repository: $PWD/.git" >&2\nexit 128',
      );

      const report = await withToolsFirst(tools, () => runDoctor(root));
      const result = pushResult(report.results);

      expect(report.ready).toBe(false);
      expect(result.status).toBe("FAIL");
      expect(result.detail).toContain(`.git points at gitdir ${gitdir},`);
    },
    processWatchdog(1),
  );

  test(
    "the worktree repair it prints runs through sh when the paths hold spaces",
    async () => {
      const base = folder("doctor-push-moved-checkout-");
      const main = join(base, "main checkout");
      const root = join(base, "my worktree");
      initRepository(main);
      git(main, "commit", "--quiet", "--allow-empty", "-m", "base");
      git(
        main,
        "worktree",
        "add",
        "--quiet",
        "--detach",
        "--no-checkout",
        root,
      );
      cpSync(readyProject(folder), root, {
        recursive: true,
        verbatimSymlinks: true,
      });
      const moved = join(base, "moved checkout");
      renameSync(main, moved);
      const detail = pushResult(
        (await runDoctor(root, { GIT_CEILING_DIRECTORIES: base })).results,
      ).detail;
      const command =
        /run (git -C <main checkout> worktree repair .*?); if its/.exec(
          detail,
        )?.[1];
      if (command === undefined)
        throw new Error(`push check printed no worktree repair: ${detail}`);

      const shell = Bun.spawnSync(
        ["sh", "-c", command.replace("<main checkout>", `'${moved}'`)],
        { env: { ...process.env, ...gitEnv }, stderr: "pipe" },
      );

      expect(command).toBe(`git -C <main checkout> worktree repair '${root}'`);
      expect(shell.exitCode, shell.stderr.toString()).toBe(0);
      expect(
        pushResult(
          (await runDoctor(root, { GIT_CEILING_DIRECTORIES: base })).results,
        ).status,
      ).toBe("ok");
    },
    processWatchdog(2),
  );

  test(
    "resolves a relative gitdir in the .git file against the repository root",
    async () => {
      const root = readyProject(folder);
      write(root, ".git", "gitdir: ../gone-relative\n");

      const result = pushResult(
        (
          await runDoctor(root, {
            GIT_CEILING_DIRECTORIES: dirname(root),
          })
        ).results,
      );

      expect(result.status).toBe("FAIL");
      expect(result.detail).toContain(
        `.git points at gitdir ${join(dirname(root), "gone-relative")},`,
      );
    },
    processWatchdog(1),
  );

  test(
    "passes on a non-SSH push URL such as DISABLED",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "https://github.com/nathanvale/bun-typescript-template.git",
      );
      git(root, "remote", "set-url", "--push", "origin", "DISABLED");

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toContain("local path");
    },
    processWatchdog(1),
  );

  test(
    "warns with the launch failure when git is missing from PATH",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const emptyPath = folder("doctor-push-empty-path-");

      const report = await runDoctor(root, { PATH: emptyPath });
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain("git could not start");
      expect(result.detail).toContain("Repair:");
      expect(result.detail).not.toContain("no origin push URL to check.");
    },
    processWatchdog(1),
  );

  test(
    "warns with git's reason when .git/config is corrupt",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "git@github.com:nathanvale/bun-typescript-template.git",
      );
      write(root, ".git/config", "[core\nbroken\n");

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain("bad config line");
      expect(result.detail).toContain("Repair:");
      expect(result.detail).not.toContain("no origin push URL to check.");
    },
    processWatchdog(1),
  );

  test(
    "warns within its bound when git does not answer",
    async () => {
      const root = readyProject(folder);
      initRepository(root);

      const { value: report, milliseconds } = await whileGitHangs(
        folder("doctor-push-slow-git-"),
        () => timed(() => runDoctor(root)),
      );
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain("timed out after 4000 ms");
      expect(result.detail).toContain("Repair:");
      expect(milliseconds).toBeLessThan(8_000);
    },
    processWatchdog(1),
  );

  test(
    "warns when git prints invalid UTF-8 for the origin push URL",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const tools = folder("doctor-push-invalid-utf8-git-");
      writeExecutable(tools, "git", "printf '\\377\\376\\n'");

      const report = await withToolsFirst(tools, () => runDoctor(root));
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain("UTF-8");
      expect(result.detail).toContain("Repair:");
    },
    processWatchdog(1),
  );
});
