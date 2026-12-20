import { REPOSITORY_CHECK_FILES } from "./recipe-copies.ts";
import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { kernelPinFile } from "../../src/pin/pin.ts";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import {
  commit,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "./git-fixture.ts";
import { spawnBounded } from "./process.ts";

const copied = [
  "src",
  ...REPOSITORY_CHECK_FILES.map((file) => `scripts/${file}`),
  "scripts/marked-block.ts",
  "CLAUDE.md",
  "CODING_STANDARDS.md",
  "mise.toml",
  "mise.lock",
  "repository-settings.json",
  "generated-repository",
  "config",
  "scripts/test-run.ts",
  "scripts/refusal-entry.ts",
  "scripts/branch-changes.ts",
  "scripts/bounded-git.ts",
  "scripts/strict-text.ts",
  "scripts/toolchain-catalog.ts",
  "scripts/toolchain-files.ts",
  "scripts/prose-gate.ts",
  "scripts/generated-files.ts",
  "tests/support/bounded-wait.ts",
  "tests/support/loopback-connect-probe.ts",
  "tests/support/quiet-test-output.ts",
  "tests/support/test-folder.ts",
  "tests/support/test-run-folder.ts",
  "tests/support/test-run-report.ts",
  "package.json",
  "bun.lock",
  ".agents/skills/agent-cli-kernel/SKILL.md",
  ".agents/skills/verify-cli/SKILL.md",
  "tests/planted-faults/patches/a7f7872-verify-cli-pointer.patch",
  "tests/planted-faults/patches/front-door-pointer-commit.patch",
  "tests/planted-faults/patches/front-door-pointer-full-skill.patch",
  kernelPinFile,
];

export function templateCopy(folder: string, omit: readonly string[] = []) {
  const copy = join(folder, "template");
  for (const path of copied)
    cpSync(join(ROOT, path), join(copy, path), { recursive: true });
  for (const path of omit) rmSync(join(copy, path), { force: true });
  initRepository(copy);
  git(copy, "add", "--all");
  commit(copy, "the template copy", {});
  return copy;
}

export async function callInCopy(
  copy: string,
  module: string,
  exported: string,
  argument: unknown,
  boundMilliseconds?: number,
  env: Readonly<Record<string, string>> = {},
) {
  const script = `const called = (await import(${JSON.stringify(join(copy, module))}))[${JSON.stringify(exported)}];
try {
  process.stdout.write(JSON.stringify({ returned: await called(JSON.parse(process.env.CALL_ARGUMENT)) }));
} catch (error) {
  process.stdout.write(JSON.stringify({ refused: { code: error.code, message: error.message } }));
}`;
  const run = await spawnBounded([process.execPath, "--eval", script], {
    cwd: copy,
    env: {
      ...inherited(),
      ...gitEnv,
      ...env,
      CALL_ARGUMENT: JSON.stringify(argument),
    },
    ...(boundMilliseconds === undefined ? {} : { boundMilliseconds }),
  });
  if (run.exit !== 0)
    throw new Error(
      `The call in the template copy exited ${run.exit}.\n${run.stderr}`,
    );
  const printed: unknown = JSON.parse(run.stdout);
  return printed;
}
