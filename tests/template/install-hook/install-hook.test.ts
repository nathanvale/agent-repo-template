import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { gitEnv, inherited } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const hookSources = [
  ".githooks",
  "generated-repository/settings/.githooks",
] as const;
type HookSource = (typeof hookSources)[number];
const installHooks = ["post-checkout", "post-merge"] as const;
const commandMilliseconds = 10_000;
const gitPath = Bun.which("git") ?? "git";

type BunStub = "records" | "fails" | "missing";

type Install = {
  readonly folder: string;
  readonly gitDir: string;
  readonly args: string;
};

type Finished = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { force: true, recursive: true });
});

function stub(path: string, body: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function recordingBun(path: string, log: string, exitCode: number): void {
  stub(
    path,
    `printf '%s\\t%s\\t%s\\n' "$(pwd -P)" "\${GIT_DIR-unset}" "$*" >> '${log}'\nexit ${exitCode}`,
  );
}

function installRepository(source: HookSource, bun: BunStub = "records") {
  const scratch = testFolder("install-hook-");
  folders.push(scratch);
  const root = join(scratch, "repo");
  const bin = join(scratch, "bin");
  const log = join(scratch, "installs.log");
  mkdirSync(bin, { recursive: true });
  if (bun !== "missing")
    recordingBun(join(bin, "bun"), log, bun === "fails" ? 1 : 0);
  const env = {
    ...inherited(),
    ...gitEnv,
    PATH: `${bin}:/usr/bin:/bin`,
  };

  function run(
    cwd: string,
    args: readonly string[],
    location: Readonly<Record<string, string>> = {},
  ): Finished {
    const result = Bun.spawnSync([gitPath, ...args], {
      cwd,
      env: { ...env, ...location },
      stdout: "pipe",
      stderr: "pipe",
      timeout: commandMilliseconds,
      killSignal: "SIGKILL",
    });
    if (result.exitedDueToTimeout)
      throw new Error(
        `git ${args.join(" ")} did not exit within ${commandMilliseconds} ms.`,
      );
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  }

  function git(...args: string[]): string {
    const result = run(root, args);
    if (result.exitCode !== 0)
      throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  }

  function commitLock(lock: string | null, subject: string): string {
    const lockPath = join(root, "bun.lock");
    if (lock === null) {
      if (existsSync(lockPath)) git("rm", "--quiet", "--", "bun.lock");
    } else {
      writeFileSync(lockPath, lock);
      git("add", "--", "bun.lock");
    }
    writeFileSync(join(root, "notes.txt"), `${subject}\n`);
    git("add", "--", "notes.txt");
    git("commit", "--quiet", "-m", subject);
    return git("rev-parse", "HEAD");
  }

  function installs(): Install[] {
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const [folder = "", gitDir = "", args = ""] = line.split("\t");
        return { folder, gitDir, args };
      });
  }

  mkdirSync(join(root, ".githooks"), { recursive: true });
  const created = run(scratch, [
    "init",
    "--quiet",
    "--initial-branch=main",
    root,
  ]);
  if (created.exitCode !== 0) throw new Error(`git init: ${created.stderr}`);
  for (const hook of installHooks) {
    const target = join(root, ".githooks", hook);
    copyFileSync(join(ROOT, source, hook), target);
    git("add", "--", `.githooks/${hook}`);
  }
  git("config", "core.hooksPath", ".githooks");
  return { scratch, root, bin, log, run, git, commitLock, installs };
}

const oneInstall = (folder: string): Install[] => [
  { folder, gitDir: "unset", args: "install --frozen-lockfile" },
];

const lockStates = [null, "lock one\n", "lock two\n"] as const;
const lockTransitions = lockStates.flatMap((from) =>
  lockStates.map((to) => [from, to] as const),
);

describe.each(hookSources)("the install hooks from %s", (source) => {
  test("ship as executable files", () => {
    for (const hook of installHooks)
      expect([hook, statSync(join(ROOT, source, hook)).mode & 0o111]).toEqual([
        hook,
        0o111,
      ]);
  });

  test.each(lockTransitions)(
    "git switch from bun.lock %p to %p installs once each way only when bun.lock changes, from the checkout root, without Git's location variables",
    (from, to) => {
      const repository = installRepository(source);
      repository.commitLock(from, "base");
      repository.git("switch", "--quiet", "-c", "other");
      repository.commitLock(to, "other");
      repository.git("switch", "--quiet", "main");
      repository.git("switch", "--quiet", "other");
      expect(repository.installs()).toEqual(
        from === to
          ? []
          : [...oneInstall(repository.root), ...oneInstall(repository.root)],
      );
    },
  );

  test("a switch run with Git's location variables set still installs without them", () => {
    const repository = installRepository(source);
    const first = repository.commitLock("lock one\n", "base");
    repository.git("switch", "--quiet", "-c", "other");
    const second = repository.commitLock("lock two\n", "other");
    const envLog = join(repository.scratch, "env.log");
    stub(
      join(repository.bin, "bun"),
      `printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "\${GIT_DIR-unset}" "\${GIT_SHALLOW_FILE-unset}" "\${GIT_PREFIX-unset}" "\${GIT_SUPER_PREFIX-unset}" "\${GIT_QUARANTINE_PATH-unset}" > '${envLog}'\nprintf '%s\\t%s\\t%s\\n' "$(pwd -P)" "\${GIT_DIR-unset}" "$*" >> '${repository.log}'\nexit 0`,
    );
    const switched = repository.run(
      repository.root,
      ["switch", "--quiet", "main"],
      {
        GIT_DIR: join(repository.root, ".git"),
        GIT_WORK_TREE: repository.root,
      },
    );
    expect(switched).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(repository.installs()).toEqual(oneInstall(repository.root));

    const direct = Bun.spawnSync(
      [join(repository.root, ".githooks/post-checkout"), first, second, "1"],
      {
        cwd: repository.root,
        env: {
          ...inherited(),
          ...gitEnv,
          PATH: `${repository.bin}:/usr/bin:/bin`,
          GIT_DIR: join(repository.scratch, "wrong.git"),
          GIT_WORK_TREE: repository.scratch,
          GIT_INDEX_FILE: join(repository.scratch, "wrong-index"),
          GIT_OBJECT_DIRECTORY: join(repository.scratch, "wrong-objects"),
          GIT_ALTERNATE_OBJECT_DIRECTORIES: repository.scratch,
          GIT_COMMON_DIR: join(repository.scratch, "wrong-common"),
          GIT_SHALLOW_FILE: join(repository.scratch, "shallow"),
          GIT_PREFIX: "subdir/",
          GIT_SUPER_PREFIX: "super/",
          GIT_QUARANTINE_PATH: join(repository.scratch, "quarantine"),
        },
        stdout: "pipe",
        stderr: "pipe",
        timeout: commandMilliseconds,
        killSignal: "SIGKILL",
      },
    );
    expect(direct.exitCode, direct.stderr.toString()).toBe(0);
    expect(readFileSync(envLog, "utf8").trim()).toBe(
      "unset\tunset\tunset\tunset\tunset",
    );
  });

  test("post-merge after git merge --squash installs once only when bun.lock changes", () => {
    for (const [from, to] of [
      ["lock one\n", "lock two\n"],
      ["lock one\n", "lock one\n"],
    ] as const) {
      const repository = installRepository(source);
      repository.commitLock(from, "base");
      repository.git("switch", "--quiet", "-c", "feature");
      repository.commitLock(to, "feature");
      repository.git("switch", "--quiet", "main");
      const before = repository.installs().length;
      repository.git("merge", "--quiet", "--squash", "feature");
      expect(repository.installs().slice(before)).toEqual(
        from === to ? [] : oneInstall(repository.root),
      );
    }
  });

  test("a file checkout that rewrites bun.lock runs no install", () => {
    const repository = installRepository(source);
    const base = repository.commitLock("lock one\n", "base");
    repository.commitLock("lock two\n", "second");
    repository.git("checkout", base, "--", "bun.lock");
    expect(repository.installs()).toEqual([]);
  });

  test("git worktree add installs once in the new worktree and exits 0", () => {
    const repository = installRepository(source);
    repository.commitLock("lock one\n", "base");
    const worktree = join(repository.scratch, "worktree");
    const added = repository.run(repository.root, [
      "worktree",
      "add",
      "--quiet",
      "--detach",
      worktree,
    ]);
    expect(added).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(repository.installs()).toEqual(oneInstall(worktree));
  });

  test.each(lockTransitions)(
    "post-merge after a merge that takes bun.lock from %p to %p installs once only when it changes",
    (from, to) => {
      const repository = installRepository(source);
      repository.commitLock(from, "base");
      repository.git("switch", "--quiet", "-c", "feature");
      repository.commitLock(to, "feature");
      repository.git("switch", "--quiet", "main");
      writeFileSync(join(repository.root, "main.txt"), "main\n");
      repository.git("add", "--", "main.txt");
      repository.git("commit", "--quiet", "-m", "main");
      const before = repository.installs().length;
      repository.git("merge", "--quiet", "--no-edit", "feature");
      expect(repository.installs().slice(before)).toEqual(
        from === to ? [] : oneInstall(repository.root),
      );
    },
  );

  test("a fast-forward git merge that changes bun.lock installs once", () => {
    const repository = installRepository(source);
    repository.commitLock("lock one\n", "base");
    repository.git("switch", "--quiet", "-c", "feature");
    repository.commitLock("lock two\n", "feature");
    repository.git("switch", "--quiet", "main");
    const before = repository.installs().length;
    repository.git("merge", "--quiet", "--ff-only", "feature");
    expect(repository.installs().slice(before)).toEqual(
      oneInstall(repository.root),
    );
  });

  test.each([
    [
      "fails",
      (worktree: string) =>
        `post-checkout: bun install --frozen-lockfile exited 1, so node_modules may not match bun.lock. Repair: run bun install --frozen-lockfile in ${worktree}.\n`,
    ],
    [
      "missing",
      (worktree: string) =>
        `post-checkout: no bun on PATH or through mise, so dependencies were not installed. Repair: run bun install --frozen-lockfile in ${worktree}.\n`,
    ],
  ] as const)(
    "git worktree add with bun that %s still exits 0 and names the cause and the repair",
    (bun, expected) => {
      const repository = installRepository(source, bun);
      repository.commitLock("lock one\n", "base");
      const worktree = join(repository.scratch, "worktree");
      const added = repository.run(repository.root, [
        "worktree",
        "add",
        "--quiet",
        "--detach",
        worktree,
      ]);
      expect(added).toEqual({
        exitCode: 0,
        stdout: "",
        stderr: expected(worktree),
      });
      expect(repository.installs()).toEqual(
        bun === "fails" ? oneInstall(worktree) : [],
      );
    },
  );

  test("post-merge with a failing install still exits 0 and names the cause and the repair", () => {
    const repository = installRepository(source, "fails");
    repository.commitLock("lock one\n", "base");
    repository.git("switch", "--quiet", "-c", "feature");
    repository.commitLock("lock two\n", "feature");
    repository.git("switch", "--quiet", "main");
    const merged = repository.run(repository.root, [
      "merge",
      "--quiet",
      "--ff-only",
      "feature",
    ]);
    expect(merged.exitCode, `${merged.stderr}${merged.stdout}`).toBe(0);
    expect(merged.stderr.split("\n").filter(Boolean).at(-1)).toBe(
      `post-merge: bun install --frozen-lockfile exited 1, so node_modules may not match bun.lock. Repair: run bun install --frozen-lockfile in ${repository.root}.`,
    );
  });

  test("the Bun that mise names runs the install before the Bun on PATH, and PATH is the fallback when mise names none", () => {
    for (const miseExit of [0, 1]) {
      const repository = installRepository(source);
      const miseLog = join(repository.scratch, "mise-installs.log");
      const miseBun = join(repository.scratch, "mise-bun", "bun");
      recordingBun(miseBun, miseLog, 0);
      stub(
        join(repository.bin, "mise"),
        `[ "$1 $2" = "which bun" ] && [ ${miseExit} = 0 ] && { echo '${miseBun}'; exit 0; }\nexit 1`,
      );
      repository.commitLock("lock one\n", "base");
      repository.git("switch", "--quiet", "-c", "other");
      repository.commitLock("lock two\n", "other");
      repository.git("switch", "--quiet", "main");
      const fromMise = existsSync(miseLog)
        ? readFileSync(miseLog, "utf8").split("\n").filter(Boolean).length
        : 0;
      expect([miseExit, fromMise, repository.installs().length]).toEqual(
        miseExit === 0 ? [0, 1, 0] : [1, 0, 1],
      );
    }
  });
});

test("the template's install hooks and the generated repository's copies match byte for byte", () => {
  for (const hook of installHooks)
    expect([
      hook,
      readFileSync(join(ROOT, hookSources[1], hook), "utf8"),
    ]).toEqual([hook, readFileSync(join(ROOT, hookSources[0], hook), "utf8")]);
});
