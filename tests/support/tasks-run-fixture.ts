import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import { testFolder } from "./test-folder.ts";
import { toolEnv } from "./tool-env.ts";

function mustRun(argv: readonly string[]): void {
  const ran = Bun.spawnSync([...argv], {
    env: toolEnv(),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (ran.exitCode !== 0)
    throw new Error(`${argv.join(" ")} failed: ${ran.stderr.toString()}`);
}

export function tasksRunFixture(prefix: string, testScript: string): string {
  const root = testFolder(prefix);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "fixture",
      private: true,
      devEngines: { packageManager: { name: "bun", version: Bun.version } },
      scripts: { build: "echo build noise line", test: testScript },
    }),
  );
  writeFileSync(join(root, ".gitignore"), "node_modules/\n.turbo/\n");
  writeFileSync(
    join(root, "turbo.json"),
    JSON.stringify({
      tasks: {
        build: { description: "Fixture build task.", outputs: [] },
        test: {
          description: "Fixture test task that hashes PATH.",
          env: ["PATH"],
          outputs: [],
        },
      },
    }),
  );
  mustRun([process.execPath, "install", `--cwd=${root}`]);
  mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
  symlinkSync(
    join(ROOT, "node_modules", ".bin", "turbo"),
    join(root, "node_modules", ".bin", "turbo"),
  );
  mustRun(["git", "-C", root, "init", "--quiet", "--initial-branch=main"]);
  mustRun([
    "git",
    "-C",
    root,
    "add",
    "--",
    ".gitignore",
    "package.json",
    "turbo.json",
  ]);
  mustRun([
    "git",
    "-C",
    root,
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "--quiet",
    "--message=fixture",
  ]);
  return root;
}
