import { describe, expect, test } from "bun:test";
import {
  pushCheck,
  readyProject,
  runDoctor,
} from "../../support/doctor-push-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git, gitEnv, initRepository } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();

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
      const result = pushCheck(report.results);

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
      const repair = pushCheck((await runDoctor(root)).results).detail.split(
        "Repair: ",
      )[1];
      if (repair === undefined) throw new Error("push check named no repair.");

      const shell = Bun.spawnSync(["sh", "-c", repair], {
        cwd: root,
        env: { ...process.env, ...gitEnv },
        stderr: "pipe",
      });

      expect(shell.stderr.toString()).toBe("");
      expect(
        git(root, "remote", "get-url", "--push", "--all", "origin").split("\n"),
      ).toEqual([https, "https://git.example.org/team/mirror.git"]);
      expect(pushCheck((await runDoctor(root)).results).status).toBe("ok");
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

        const result = pushCheck((await runDoctor(root)).results);

        expect({ urls, status: result.status }).toEqual({
          urls,
          status: urls.includes(ssh) ? "WARN" : "ok",
        });
      }
    },
    processWatchdog(14),
  );
});
