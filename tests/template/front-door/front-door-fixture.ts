import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { toolEnv } from "../../support/tool-env.ts";

const cli = join(ROOT, "src", "cli.ts");

export function runFrontDoor(
  args: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
) {
  const ran = Bun.spawnSync([process.execPath, cli, ...args], {
    ...(extraEnv === undefined ? {} : { env: toolEnv(extraEnv) }),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

export function writeCorruptStateStore(stateHome: string): void {
  mkdirSync(join(stateHome, "coordination"), {
    recursive: true,
    mode: 0o700,
  });
  mkdirSync(join(stateHome, "staging"), { recursive: true, mode: 0o700 });
  mkdirSync(join(stateHome, "operations", "unexpected-entry"), {
    recursive: true,
    mode: 0o700,
  });
  chmodSync(stateHome, 0o700);
  chmodSync(join(stateHome, "operations"), 0o700);
  const formatBody = JSON.stringify({
    journal: "contract3.state",
    format: 1,
    kind: "format",
  });
  const formatDigest = createHash("sha256")
    .update("format\n")
    .update(formatBody)
    .digest("hex");
  writeFileSync(
    join(stateHome, "format"),
    `C3S1 format ${String(Buffer.byteLength(formatBody)).padStart(10, "0")} ${formatDigest}\n${formatBody}\n`,
  );
}
