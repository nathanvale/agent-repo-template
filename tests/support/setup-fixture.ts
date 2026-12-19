import { cpSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import { bunSupportFloor } from "./bun-pin.ts";
import { withoutRepositoryLocation } from "../../scripts/git-environment.ts";
import { git } from "./git-fixture.ts";
import { readRealToolchainPin } from "./mise-fixture.ts";
import { spawnBounded } from "./process.ts";
import { testFolder } from "./test-folder.ts";
import { readKernelPin } from "../../src/pin/pin.ts";

export type SetupFixture = {
  readonly root: string;
  readonly stateHome: string;
};

export function setupFixture(testScript: string): SetupFixture {
  const root = testFolder("setup-checkout-");
  const stateHome = testFolder("setup-state-");
  cpSync(join(ROOT, "src"), join(root, "src"), { recursive: true });
  cpSync(join(ROOT, "scripts"), join(root, "scripts"), { recursive: true });
  const report = "tests/support/test-run-report.ts";
  const sinks = [
    "generated-repository/scripts/refusal-entry.ts",
    "generated-repository/scripts/branch-changes.ts",
    "generated-repository/scripts/bounded-git.ts",
    "generated-repository/scripts/strict-text.ts",
    "generated-repository/scripts/toolchain-catalog.ts",
    "generated-repository/scripts/toolchain-files.ts",
    "generated-repository/scripts/prose-gate.ts",
    "generated-repository/scripts/generated-files.ts",
  ];
  for (const file of [report, ...sinks])
    cpSync(join(ROOT, file), join(root, file));
  cpSync(join(ROOT, "kernel-pin.json"), join(root, "kernel-pin.json"));
  cpSync(join(ROOT, "mise.toml"), join(root, "mise.toml"));
  cpSync(join(ROOT, "mise.lock"), join(root, "mise.lock"));
  const pin = readKernelPin(ROOT);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "bun-typescript-template",
      private: true,
      ...bunSupportFloor(readRealToolchainPin()),
      scripts: { build: "echo build", test: testScript },
      dependencies: {
        "agent-cli-kernel": `github:nathanvale/agent-cli-kernel#${pin.commit}`,
      },
    }),
  );
  writeFileSync(
    join(root, "turbo.json"),
    JSON.stringify({
      tasks: {
        build: { description: "Fixture build task.", outputs: [] },
        test: { description: "Fixture test task.", outputs: [] },
      },
    }),
  );
  writeFileSync(join(root, ".gitignore"), "node_modules\n.turbo/\n");
  symlinkSync(join(ROOT, "node_modules"), join(root, "node_modules"));
  git(root, "init", "--quiet", "--initial-branch=main");
  git(
    root,
    "add",
    "--",
    ".gitignore",
    "package.json",
    "turbo.json",
    "src",
    "scripts",
    report,
    ...sinks,
    "kernel-pin.json",
    "mise.toml",
    "mise.lock",
  );
  git(
    root,
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "--quiet",
    "--message=fixture",
  );
  return { root, stateHome };
}

export async function runInFixture(
  fixture: SetupFixture,
  args: readonly string[],
  environment: Record<string, string | undefined>,
) {
  const result = await spawnBounded(
    [process.execPath, join(fixture.root, "src/cli.ts"), ...args],
    {
      cwd: fixture.root,
      env: {
        ...withoutRepositoryLocation(environment),
        BUN_CONFIG_REGISTRY: "http://127.0.0.1:9",
        XDG_STATE_HOME: fixture.stateHome,
      },
      boundMilliseconds: 180_000,
    },
  );
  return {
    exitCode: result.exit,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}
