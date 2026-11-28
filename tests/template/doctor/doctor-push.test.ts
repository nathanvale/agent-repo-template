import { describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { type CheckResult, doctor } from "../../../src/doctor.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { git, initRepository } from "../../support/git-fixture.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();

function readyProject(): string {
  const root = folder("doctor-push-");
  copyFileSync(
    join(repository, "kernel-pin.json"),
    join(root, "kernel-pin.json"),
  );
  write(
    root,
    "package.json",
    JSON.stringify({ packageManager: `bun@${Bun.version}` }),
  );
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

describe("doctor push transport check", () => {
  test("warns on an scp-form SSH origin URL and repairs to HTTPS without the user", async () => {
    const root = readyProject();
    initRepository(root);
    git(
      root,
      "remote",
      "add",
      "origin",
      "git@github.com:nathanvale/bun-typescript-template.git",
    );

    const report = await doctor(root);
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
    const customHost = pushCheck((await doctor(root)).results);

    expect(customHost.status).toBe("WARN");
    expect(customHost.detail).toContain(
      "Repair: git remote set-url --push origin https://git.example.org/team/sub/repo.git",
    );
    expect(customHost.detail).not.toContain("deploy@");
  });

  test("warns on an ssh:// origin URL with user and port and drops both in the repair URL", async () => {
    const root = readyProject();
    initRepository(root);
    git(
      root,
      "remote",
      "add",
      "origin",
      "ssh://git@git.example.org:2222/team/repo.git",
    );

    const report = await doctor(root);
    const result = pushCheck(report.results);

    expect(report.ready).toBe(true);
    expect(result.status).toBe("WARN");
    expect(result.detail).toContain(
      "Repair: git remote set-url --push origin https://git.example.org/team/repo.git",
    );
    expect(result.detail).not.toContain("git@");
    expect(result.detail).not.toContain(":2222");
  });

  test("passes on an HTTPS origin URL", async () => {
    const root = readyProject();
    initRepository(root);
    git(
      root,
      "remote",
      "add",
      "origin",
      "https://github.com/nathanvale/bun-typescript-template.git",
    );

    const report = await doctor(root);
    const result = pushCheck(report.results);

    expect(report.ready).toBe(true);
    expect(result.status).toBe("ok");
    expect(result.detail).toContain("HTTPS");
  });

  test("passes when origin pushurl is HTTPS even though fetch url is SSH", async () => {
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

    const report = await doctor(root);
    const result = pushCheck(report.results);

    expect(report.ready).toBe(true);
    expect(result.status).toBe("ok");
    expect(result.detail).toContain("HTTPS");
  });

  test("warns when origin pushurl is SSH even though fetch url is HTTPS", async () => {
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

    const report = await doctor(root);
    const result = pushCheck(report.results);

    expect(report.ready).toBe(true);
    expect(result.status).toBe("WARN");
    expect(result.detail).toContain(
      "Repair: git remote set-url --push origin https://github.com/nathanvale/bun-typescript-template.git",
    );
  });

  test("passes when the repository has no origin remote", async () => {
    const root = readyProject();
    initRepository(root);

    const report = await doctor(root);
    const result = pushCheck(report.results);

    expect(report.ready).toBe(true);
    expect(result.status).toBe("ok");
    expect(result.detail).toBe("no origin push URL to check.");
  });

  test("passes when the directory is not a git repository", async () => {
    const root = readyProject();

    const report = await doctor(root);
    const result = pushCheck(report.results);

    expect(report.ready).toBe(true);
    expect(result.status).toBe("ok");
    expect(result.detail).toBe("no origin push URL to check.");
  });

  test("passes on a non-SSH push URL such as DISABLED", async () => {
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

    const report = await doctor(root);
    const result = pushCheck(report.results);

    expect(report.ready).toBe(true);
    expect(result.status).toBe("ok");
    expect(result.detail).toContain("local path");
  });
});
