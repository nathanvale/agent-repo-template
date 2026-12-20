import { afterEach } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { kernelPinFile } from "../../src/pin/pin.ts";
import { testFolder } from "./test-folder.ts";

export function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

export function writeExecutable(
  root: string,
  name: string,
  body: string,
): string {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

export function ownedFolders(): (prefix: string) => string {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
  }, 60_000);
  return (prefix) => {
    const path = testFolder(prefix);
    folders.push(path);
    return path;
  };
}

const templateRoot = join(import.meta.dir, "../..");

export const doctorSources: readonly string[] = [
  "src/dependency-advisory/dependency-advisory.ts",
  "src/dependency-advisory/report.ts",
  "src/shared/cli-error.ts",
  "src/doctor/doctor.ts",
  "src/shared/git-identities.ts",
  "src/pin/pin.ts",
  "src/kernel/kernel.ts",
  "src/shared/git-environment.ts",
  "src/toolchain/toolchain.ts",
  "scripts/check-toolchain.ts",
  "scripts/refusal-entry.ts",
  "generated-repository/scripts/refusal-entry.ts",
  "scripts/branch-changes.ts",
  "generated-repository/scripts/branch-changes.ts",
  "scripts/bounded-git.ts",
  "generated-repository/scripts/bounded-git.ts",
  "scripts/strict-text.ts",
  "generated-repository/scripts/strict-text.ts",
  "scripts/mise-adapter.ts",
  "scripts/toolchain-catalog.ts",
  "generated-repository/scripts/toolchain-catalog.ts",
  "scripts/toolchain-diagnostics.ts",
  "scripts/toolchain-files.ts",
  "generated-repository/scripts/toolchain-files.ts",
  "scripts/prose-gate.ts",
  "generated-repository/scripts/prose-gate.ts",
  "scripts/generated-files.ts",
  "generated-repository/scripts/generated-files.ts",
  "scripts/toolchain-workflows.ts",
  "scripts/process-runner.ts",
  "scripts/git-environment.ts",
  kernelPinFile,
  "mise.toml",
  "mise.lock",
];

export function doctorKernelFiles(): Record<string, string> {
  return Object.fromEntries(
    [
      kernelPinFile,
      "mise.toml",
      "mise.lock",
      "node_modules/agent-cli-kernel/.bun-tag",
    ].map((path) => [path, readFileSync(join(templateRoot, path), "utf8")]),
  );
}

export function testRunFiles(): Record<string, string> {
  return Object.fromEntries(
    [
      "bunfig.toml",
      "scripts/git-environment.ts",
      "scripts/process-runner.ts",
      "scripts/test-run.ts",
      "scripts/refusal-entry.ts",
      "generated-repository/scripts/refusal-entry.ts",
      "scripts/branch-changes.ts",
      "generated-repository/scripts/branch-changes.ts",
      "scripts/bounded-git.ts",
      "generated-repository/scripts/bounded-git.ts",
      "scripts/strict-text.ts",
      "generated-repository/scripts/strict-text.ts",
      "scripts/toolchain-catalog.ts",
      "generated-repository/scripts/toolchain-catalog.ts",
      "scripts/toolchain-files.ts",
      "generated-repository/scripts/toolchain-files.ts",
      "scripts/prose-gate.ts",
      "generated-repository/scripts/prose-gate.ts",
      "scripts/generated-files.ts",
      "generated-repository/scripts/generated-files.ts",
      "tests/support/quiet-test-output.ts",
      "tests/support/test-run-folder.ts",
      "tests/support/test-run-report.ts",
    ].map((path) => [path, readFileSync(join(templateRoot, path), "utf8")]),
  );
}
