import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import { tasksRunFixture } from "./tasks-run-fixture.ts";
import { toolEnv } from "./tool-env.ts";

const cli = join(ROOT, "src", "cli.ts");

export const stopPayload = JSON.stringify({
  session_id: "fixture-session",
  transcript_path: "/dev/null",
  cwd: "fixture",
  hook_event_name: "Stop",
  stop_hook_active: false,
});

export type Ran = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export function runWith(
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
  stdin?: string,
): Ran {
  const ran = Bun.spawnSync([...argv], {
    env,
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 240_000,
    killSignal: "SIGKILL",
  });
  return {
    exitCode: ran.exitCode ?? 1,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

export function stateEnv(stateHome: string): Record<string, string> {
  return toolEnv({ TEMPLATE_STATE_HOME: stateHome });
}

export function containing(text: string): unknown {
  return expect.stringContaining(text);
}

export function cliJson(
  args: readonly string[],
  env: Readonly<Record<string, string>>,
) {
  const ran = runWith([process.execPath, cli, ...args, "--json"], env);
  return {
    exitCode: ran.exitCode,
    envelope: JSON.parse(ran.stdout) as unknown,
  };
}

export function stopHookFixture(prefix: string): string {
  return tasksRunFixture(prefix, "echo passing");
}

export function plantTest(root: string, script: string): void {
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "fixture",
      private: true,
      devEngines: { packageManager: { name: "bun", version: Bun.version } },
      scripts: { build: "echo build noise line", test: script },
    }),
  );
}
