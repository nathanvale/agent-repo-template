import { describe, expect, test } from "bun:test";
import {
  pushResult,
  readyProject,
  runDoctor,
} from "../../support/doctor-push-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git, gitEnv, initRepository } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();

async function runRepair(
  root: string,
): Promise<{ exitCode: number; stderr: string }> {
  const detail = pushResult((await runDoctor(root)).results).detail;
  const repair = detail.split("Repair: ")[1];
  if (repair === undefined)
    throw new Error(`push check named no repair: ${detail}`);
  const shell = Bun.spawnSync(["sh", "-c", repair], {
    cwd: root,
    env: { ...process.env, ...gitEnv },
    stderr: "pipe",
  });
  return { exitCode: shell.exitCode, stderr: shell.stderr.toString() };
}

function pushUrls(root: string): string[] {
  return git(root, "remote", "get-url", "--push", "--all", "origin").split(
    "\n",
  );
}

describe("doctor push transport check", () => {
  test(
    "warns on every SSH origin push URL, not only the first, and names each one",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const https = "https://github.com/nathanvale/bun-typescript-template.git";
      const ssh = "git+ssh://git@git.example.org/team/mirror.git";
      git(root, "remote", "add", "origin", https);
      git(root, "remote", "set-url", "--add", "--push", "origin", https);
      git(root, "remote", "set-url", "--add", "--push", "origin", ssh);

      const report = await runDoctor(root);
      const result = pushResult(report.results);

      expect(report.ready).toBe(true);
      expect(result).toEqual({
        status: "WARN",
        check: "push",
        detail:
          "origin pushes over SSH to git+ssh://git@git.example.org/team/mirror.git, which can drop while the pre-push fault replay runs. Repair: git remote set-url --push origin https://git.example.org/team/mirror.git '^git\\+ssh://git@git\\.example\\.org/team/mirror\\.git$'",
      });
    },
    processWatchdog(1),
  );

  test(
    "the named repair moves the SSH push URL to HTTPS and leaves the others",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const https = "https://github.com/nathanvale/bun-typescript-template.git";
      git(root, "remote", "add", "origin", https);
      git(root, "remote", "set-url", "--add", "--push", "origin", https);
      git(
        root,
        "remote",
        "set-url",
        "--add",
        "--push",
        "origin",
        "git+ssh://git@git.example.org/team/mirror.git",
      );
      const repair = await runRepair(root);

      expect(repair).toEqual({ exitCode: 0, stderr: "" });
      expect(pushUrls(root)).toEqual([
        https,
        "https://git.example.org/team/mirror.git",
      ]);
      expect(pushResult((await runDoctor(root)).results).status).toBe("ok");
    },
    processWatchdog(2),
  );

  test(
    "the named repair moves an SSH url entry to HTTPS when origin has no pushurl",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const https = "https://github.com/nathanvale/bun-typescript-template.git";
      git(root, "remote", "add", "origin", https);
      git(
        root,
        "config",
        "--add",
        "remote.origin.url",
        "git@git.example.org:team/mirror.git",
      );
      expect(pushResult((await runDoctor(root)).results).status).toBe("WARN");

      const repair = await runRepair(root);

      expect(repair).toEqual({ exitCode: 0, stderr: "" });
      expect(pushUrls(root)).toEqual([
        https,
        "https://git.example.org/team/mirror.git",
      ]);
      expect(pushResult((await runDoctor(root)).results).status).toBe("ok");
    },
    processWatchdog(3),
  );

  test(
    "names a repeated SSH push URL once and its repair moves every copy to HTTPS",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const https = "https://github.com/nathanvale/bun-typescript-template.git";
      const ssh = "git@git.example.org:team/mirror.git";
      git(root, "remote", "add", "origin", https);
      git(root, "remote", "set-url", "--add", "--push", "origin", https);
      git(root, "remote", "set-url", "--add", "--push", "origin", ssh);
      git(root, "remote", "set-url", "--add", "--push", "origin", ssh);
      const detail = pushResult((await runDoctor(root)).results).detail;
      expect(detail.split(ssh).length - 1).toBe(1);

      const repair = await runRepair(root);

      expect(repair).toEqual({ exitCode: 0, stderr: "" });
      expect(pushUrls(root)).toEqual([
        https,
        "https://git.example.org/team/mirror.git",
      ]);
      expect(pushResult((await runDoctor(root)).results).status).toBe("ok");
    },
    processWatchdog(4),
  );

  test(
    "quotes an HTTPS target that holds a space so the printed repairs run through sh",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const https = "https://github.com/nathanvale/bun-typescript-template.git";
      git(
        root,
        "remote",
        "add",
        "origin",
        "git@git.example.org:team/my mirror.git",
      );
      expect(await runRepair(root)).toEqual({ exitCode: 0, stderr: "" });
      expect(pushUrls(root)).toEqual([
        "https://git.example.org/team/my mirror.git",
      ]);

      git(root, "config", "--unset-all", "remote.origin.pushurl");
      git(root, "remote", "set-url", "--add", "--push", "origin", https);
      git(
        root,
        "remote",
        "set-url",
        "--add",
        "--push",
        "origin",
        "git@git.example.org:team/my mirror.git",
      );

      expect(await runRepair(root)).toEqual({ exitCode: 0, stderr: "" });
      expect(pushUrls(root)).toEqual([
        https,
        "https://git.example.org/team/my mirror.git",
      ]);
    },
    processWatchdog(2),
  );

  test(
    "warns exactly when some origin push URL is SSH, for every order of up to three",
    async () => {
      const https = "https://github.com/nathanvale/repo.git";
      const ssh = "git@github.com:nathanvale/repo.git";
      const layouts = [1, 2, 3].flatMap((length) =>
        Array.from({ length: 2 ** length }, (_, bits) =>
          Array.from({ length }, (_, index) =>
            ((bits >> index) & 1) === 1 ? ssh : https,
          ),
        ),
      );

      for (const urls of layouts) {
        const root = readyProject(folder);
        initRepository(root);
        git(root, "remote", "add", "origin", https);
        for (const url of urls)
          git(root, "remote", "set-url", "--add", "--push", "origin", url);

        const result = pushResult((await runDoctor(root)).results);

        expect({ urls, status: result.status }).toEqual({
          urls,
          status: urls.includes(ssh) ? "WARN" : "ok",
        });
      }
    },
    processWatchdog(14),
  );

  test(
    "warns with a pushInsteadOf-aware repair when url.<ssh>.pushInsteadOf rewrites an HTTPS origin to SSH, and ignores unrelated pushInsteadOf rules",
    async () => {
      const root = readyProject(folder);
      initRepository(root);
      const https = "https://github.com/nathanvale/repo.git";
      git(root, "remote", "add", "origin", https);
      git(
        root,
        "config",
        "url.git@other.example.org:.pushInsteadOf",
        "https://other.example.org/",
      );

      const unrelated = pushResult((await runDoctor(root)).results);
      expect(unrelated.status, unrelated.detail).toBe("ok");

      git(
        root,
        "config",
        "url.git@github.com:.pushInsteadOf",
        "https://github.com/",
      );

      const rewritten = pushResult((await runDoctor(root)).results);
      expect(rewritten.status, rewritten.detail).toBe("WARN");
      expect(rewritten.detail).toContain("pushInsteadOf");
      expect(rewritten.detail).toContain("git config --unset-all");
      expect(rewritten.detail).not.toContain("git remote set-url");

      git(root, "config", "--unset-all", "url.git@github.com:.pushInsteadOf");
      const cleared = pushResult((await runDoctor(root)).results);
      expect(cleared.status, cleared.detail).toBe("ok");

      git(
        root,
        "remote",
        "set-url",
        "origin",
        "git@github.com:nathanvale/repo.git",
      );
      git(
        root,
        "config",
        "url.git@github.com:.pushInsteadOf",
        "https://github.com/",
      );
      const directSsh = pushResult((await runDoctor(root)).results);
      expect(directSsh.status, directSsh.detail).toBe("WARN");
      expect(directSsh.detail).toContain("git remote set-url --push origin");
    },
    processWatchdog(5),
  );
});
