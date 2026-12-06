import { describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type CheckResult,
  type DoctorReport,
  doctor,
} from "../../../src/doctor.ts";
import {
  ownedFolders,
  write,
  writeExecutable,
} from "../../support/fixture-files.ts";
import { bunPin } from "../../support/bun-pin.ts";
import { git, gitEnv, initRepository } from "../../support/git-fixture.ts";
import {
  timed,
  whileGitHangs,
  withToolsFirst,
} from "../../support/hung-git.ts";
import { processWatchdog } from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();

function readyProject(): string {
  const root = folder("doctor-push-");
  copyFileSync(
    join(repository, "kernel-pin.json"),
    join(root, "kernel-pin.json"),
  );
  copyFileSync(join(repository, "mise.toml"), join(root, "mise.toml"));
  copyFileSync(join(repository, "mise.lock"), join(root, "mise.lock"));
  write(root, "package.json", JSON.stringify(bunPin(Bun.version)));
  write(
    root,
    "node_modules/typescript-eslint/package.json",
    '{"name":"typescript-eslint","main":"index.js"}',
  );
  write(
    root,
    "node_modules/typescript-eslint/index.js",
    "module.exports = {};",
  );
  write(
    root,
    "node_modules/typescript/package.json",
    '{"name":"typescript","version":"6.0.2","main":"index.js"}',
  );
  write(
    root,
    "node_modules/typescript/index.js",
    'module.exports = { version: "6.0.2" };',
  );
  write(
    root,
    "node_modules/@typescript/native/package.json",
    '{"version":"7.1.0-beta"}',
  );
  write(
    root,
    "node_modules/fallow-type-aware/package.json",
    '{"name":"fallow-type-aware","version":"3.43.2"}',
  );
  write(
    root,
    "node_modules/fallow-type-aware/node_modules/typescript/package.json",
    '{"version":"7.0.2"}',
  );
  write(
    root,
    "node_modules/.bin/tsc",
    "#!/bin/sh\necho 'Version 7.1.0-beta'\n",
  );
  chmodSync(join(root, "node_modules/.bin/tsc"), 0o755);
  write(
    root,
    "node_modules/.bin/fallow",
    '#!/bin/sh\necho \'{"status":"pass","checks":[]}\'\n',
  );
  chmodSync(join(root, "node_modules/.bin/fallow"), 0o755);
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(
    join(repository, "node_modules/agent-cli-kernel"),
    join(root, "node_modules/agent-cli-kernel"),
  );
  return root;
}

function pushCheck(results: readonly CheckResult[]): CheckResult {
  const found = results.find((result) => result.check === "push");
  if (found === undefined) throw new Error("doctor report has no push check.");
  return found;
}

async function runDoctor(
  root: string,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<DoctorReport> {
  const overrides: Readonly<Record<string, string>> = {
    ...gitEnv,
    ...extraEnv,
  };
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return await doctor(root);
  } finally {
    for (const [key, previous] of saved)
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
  }
}

describe("doctor push transport check", () => {
  test(
    "warns on an scp-form SSH origin URL and repairs to HTTPS without the user",
    async () => {
      const root = readyProject();
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "git@github.com:nathanvale/bun-typescript-template.git",
      );

      const report = await runDoctor(root);
      const result = pushCheck(report.results);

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
      const customHost = pushCheck((await runDoctor(root)).results);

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
      const root = readyProject();
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "ssh://git@git.example.org:2222/team/repo.git",
      );

      const report = await runDoctor(root);
      const result = pushCheck(report.results);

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
      const root = readyProject();
      initRepository(root);
      git(
        root,
        "remote",
        "add",
        "origin",
        "https://github.com/nathanvale/bun-typescript-template.git",
      );

      const report = await runDoctor(root);
      const result = pushCheck(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toContain("HTTPS");
    },
    processWatchdog(1),
  );

  test(
    "passes when origin pushurl is HTTPS even though fetch url is SSH",
    async () => {
      const root = readyProject();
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
      const result = pushCheck(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toContain("HTTPS");
    },
    processWatchdog(1),
  );

  test(
    "warns when origin pushurl is SSH even though fetch url is HTTPS",
    async () => {
      const root = readyProject();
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
      const result = pushCheck(report.results);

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
      const root = readyProject();
      initRepository(root);

      const report = await runDoctor(root);
      const result = pushCheck(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toBe("no origin push URL to check.");
    },
    processWatchdog(1),
  );

  test(
    "passes when the directory is not a git repository",
    async () => {
      const root = readyProject();

      const report = await runDoctor(root, {
        GIT_CEILING_DIRECTORIES: dirname(root),
      });
      const result = pushCheck(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toBe("no origin push URL to check.");
    },
    processWatchdog(1),
  );

  test(
    "passes on a non-SSH push URL such as DISABLED",
    async () => {
      const root = readyProject();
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
      const result = pushCheck(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("ok");
      expect(result.detail).toContain("local path");
    },
    processWatchdog(1),
  );

  test(
    "warns with the launch failure when git is missing from PATH",
    async () => {
      const root = readyProject();
      initRepository(root);
      const emptyPath = folder("doctor-push-empty-path-");

      const report = await runDoctor(root, { PATH: emptyPath });
      const result = pushCheck(report.results);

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
      const root = readyProject();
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
      const result = pushCheck(report.results);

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
      const root = readyProject();
      initRepository(root);

      const { value: report, milliseconds } = await whileGitHangs(
        folder("doctor-push-slow-git-"),
        () => timed(() => runDoctor(root)),
      );
      const result = pushCheck(report.results);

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
      const root = readyProject();
      initRepository(root);
      const tools = folder("doctor-push-invalid-utf8-git-");
      writeExecutable(tools, "git", "printf '\\377\\376\\n'");

      const report = await withToolsFirst(tools, () => runDoctor(root));
      const result = pushCheck(report.results);

      expect(report.ready).toBe(true);
      expect(result.status).toBe("WARN");
      expect(result.detail).toContain("UTF-8");
      expect(result.detail).toContain("Repair:");
    },
    processWatchdog(1),
  );
});
