import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { runFallowGate } from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();

function worktrees(root: string): number {
  return git(root, "worktree", "list").split("\n").length;
}

function fakeFallowFixture(script: string): string {
  const root = folder("fallow-gate-hung-");
  initRepository(root);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  const fallowBin = join(root, "node_modules/.bin/fallow");
  writeFileSync(fallowBin, script);
  chmodSync(fallowBin, 0o755);
  commitIn(root, "base", {
    ".gitignore": "node_modules\n",
    "package.json": '{"name":"fixture","private":true}\n',
    "src/index.ts": "export const one = 1;\n",
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  write(root, "src/index.ts", "export const one = 2;\n");
  git(root, "add", "--", "src/index.ts");
  return root;
}

function realFallowFixture(): string {
  const root = folder("fallow-gate-limit-");
  initRepository(root);
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  commitIn(root, "base", {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": '{"name":"fixture","private":true}\n',
    "src/index.ts": "export const one = 1;\n",
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("the Fallow subprocess limit and cleanup", () => {
  test.each([
    ["exits on SIGTERM", false],
    ["traps SIGTERM and requires SIGKILL", true],
  ] as const)(
    "a fake Fallow that never exits (%s) is stopped at the limit with a Repair line, kills its process group and leaves no temp folder",
    async (_label, ignoreTerm) => {
      const pidFile = join(folder("fallow-gate-pid-"), "child.pid");
      const tempRoot = folder("fallow-gate-tmp-");
      const script = [
        "#!/bin/sh",
        ...(ignoreTerm ? ['trap "" TERM'] : []),
        "sleep 300 &",
        `echo $! > "${pidFile}"`,
        "wait",
      ].join("\n");
      const root = fakeFallowFixture(`${script}\n`);
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-install",
          join(repository, "generated-repository/scripts/check-fallow-gate.ts"),
          "--staged",
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            TMPDIR: tempRoot,
            FALLOW_GATE_TIMEOUT_MS: "250",
          },
          stdout: "pipe",
          stderr: "pipe",
          detached: true,
        },
      );
      let hung = false;
      const watchdog = setTimeout(() => {
        hung = true;
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          return;
        }
      }, 3_000);
      let stderr: string;
      let exitCode: number;
      try {
        [stderr, exitCode] = await Promise.all([
          new Response(child.stderr).text(),
          child.exited,
        ]);
      } finally {
        clearTimeout(watchdog);
      }
      expect(hung).toBe(false);
      expect(exitCode).toBe(2);
      expect(stderr).toContain("fallow audit did not finish within 250 ms.");
      expect(stderr).toContain("Repair:");
      expect(worktrees(root)).toBe(1);
      expect(
        readdirSync(tempRoot).filter((name) =>
          name.startsWith("fallow-audit-"),
        ),
      ).toEqual([]);
      if (existsSync(pidFile)) {
        const grandchildPid = Number(readFileSync(pidFile, "utf8").trim());
        expect(Number.isInteger(grandchildPid)).toBe(true);
        expect(processAlive(grandchildPid)).toBe(false);
      }
    },
  );

  test.each(["0", "-5", "not-a-number", "1.5"] as const)(
    "refuses invalid FALLOW_GATE_TIMEOUT_MS=%s with a Repair line",
    async (badLimit) => {
      const root = realFallowFixture();
      const done = await runFallowGate([], root, () => {}, {
        ...process.env,
        FALLOW_GATE_TIMEOUT_MS: badLimit,
      });
      expect(done.code).toBe(2);
      expect(done.stderr).toContain("FALLOW_GATE_TIMEOUT_MS");
      expect(done.stderr).toContain("Repair:");
    },
  );
});
