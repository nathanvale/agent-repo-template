import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { bunSupportFloor } from "./bun-pin.ts";
import { testRunFiles } from "./fixture-files.ts";
import { readRealToolchainPin } from "./mise-fixture.ts";
import { testFolder } from "./test-folder.ts";

const repository = join(import.meta.dir, "../..");

export function copyPinFiles(root: string): void {
  copyFileSync(
    join(repository, "kernel-pin.json"),
    join(root, "kernel-pin.json"),
  );
  copyFileSync(join(repository, "mise.toml"), join(root, "mise.toml"));
  copyFileSync(join(repository, "mise.lock"), join(root, "mise.lock"));
}

export type FallowCheck = {
  readonly id: string;
  readonly status: string;
  readonly message: string;
  readonly remediation?: {
    readonly command: string;
    readonly cwd: string;
    readonly mutating: boolean;
  };
};

export type FallowDoctorReport = {
  readonly status: string;
  readonly checks: readonly FallowCheck[];
};

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function linkKernel(root: string): void {
  mkdirSync(join(root, "node_modules"), { recursive: true });
  symlinkSync(
    join(repository, "node_modules/agent-cli-kernel"),
    join(root, "node_modules/agent-cli-kernel"),
  );
  symlinkSync(
    join(repository, "node_modules/@logtape"),
    join(root, "node_modules/@logtape"),
  );
  symlinkSync(
    join(repository, "node_modules/@changesets"),
    join(root, "node_modules/@changesets"),
  );
}

function installedToolchain(lintVersion: string): Record<string, string> {
  return {
    "node_modules/typescript-eslint/package.json":
      '{"name":"typescript-eslint","main":"index.js"}',
    "node_modules/typescript-eslint/index.js": "module.exports = {};",
    "node_modules/typescript/package.json": `{"name":"typescript","version":"${lintVersion}","main":"index.js"}`,
    "node_modules/typescript/index.js": `module.exports = { version: "${lintVersion}" };`,
    "node_modules/@typescript/native/package.json": '{"version":"7.1.1-rc"}',
    "node_modules/fallow-type-aware/package.json":
      '{"name":"fallow-type-aware","version":"3.43.2"}',
    "node_modules/fallow-type-aware/node_modules/typescript/package.json":
      '{"version":"7.0.2"}',
    "node_modules/.bin/tsc": "#!/bin/sh\necho 'Version 7.1.1-rc'\n",
  };
}

export function fallowDoctor(
  report: FallowDoctorReport | string,
  exitCode = 0,
): string {
  const body = typeof report === "string" ? report : JSON.stringify(report);
  return `#!/bin/sh\ncat <<'REPORT'\n${body}\nREPORT\nexit ${exitCode}\n`;
}

const ready = { status: "pass", checks: [] };

export function doctorFixture() {
  const projects: string[] = [];

  function project(
    manifest: Record<string, unknown>,
    files: Record<string, string> = {},
    withKernel = true,
  ) {
    const root = testFolder("doctor-");
    projects.push(root);
    cpSync(join(repository, "src"), join(root, "src"), { recursive: true });
    cpSync(join(repository, "scripts"), join(root, "scripts"), {
      recursive: true,
    });
    copyPinFiles(root);
    write(root, "package.json", JSON.stringify(manifest));
    for (const [path, content] of Object.entries({
      ...testRunFiles(),
      ...files,
    }))
      write(root, path, content);
    if (withKernel) linkKernel(root);
    return root;
  }

  function withToolchain(
    lintVersion: string,
    files: Record<string, string> = {},
    fallow: string | null = fallowDoctor(ready),
  ) {
    const installed = installedToolchain(lintVersion);
    const root = project(bunSupportFloor(readRealToolchainPin()), {
      ...(fallow === null
        ? installed
        : { ...installed, "node_modules/.bin/fallow": fallow }),
      ...files,
    });
    chmodSync(join(root, "node_modules/.bin/tsc"), 0o755);
    if (fallow !== null)
      chmodSync(join(root, "node_modules/.bin/fallow"), 0o755);
    return root;
  }

  function cleanup() {
    for (const root of projects) rmSync(root, { recursive: true });
  }

  return { project, withToolchain, cleanup };
}

export function runDoctorScript(
  root: string,
  script: string,
  args: string[] = [],
  cwd = root,
) {
  const stateHome = join(root, ".xdg-state");
  mkdirSync(stateHome, { recursive: true });
  const result = Bun.spawnSync(
    [process.execPath, join(root, script), ...args],
    {
      cwd,
      env: { ...process.env, XDG_STATE_HOME: stateHome, NO_COLOR: "1" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  return {
    exitCode: result.exitCode,
    stdout,
    stderr,
    lines: stdout.split("\n"),
  };
}
