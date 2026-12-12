import { expect, test } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFallowGate } from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { templateUpgradeCommitCommand } from "../../../src/template-upgrade/template-upgrade.ts";
import {
  ownedFolders,
  write,
  writeExecutable,
} from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";

const repository = join(import.meta.dir, "../../..");
const gateScript = join(
  repository,
  "generated-repository/scripts/check-fallow-gate.ts",
);
const folder = ownedFolders();
const one = "1".repeat(40);
const two = "2".repeat(40);
const subject = "Upgrade template 1111111 to 2222222";
const shellMilliseconds = 60_000;

function fallowConfig(ignorePatterns: readonly string[]): string {
  return `${JSON.stringify({
    rules: { "weakened-tests": "error", "added-suppression": "error" },
    audit: { gate: "all" },
    ...(ignorePatterns.length > 0 ? { ignorePatterns } : {}),
  })}\n`;
}

function withoutUpgradeAllowance(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...gitEnv,
  };
  delete env.TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS;
  return env;
}

function stagedUpgrade(): string {
  const root = folder("fallow-gate-commit-message-");
  initRepository(root);
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  commitIn(root, "base", {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": `${JSON.stringify({ name: "fixture", private: true, type: "module", main: "src/index.ts" })}\n`,
    ".fallowrc.json": fallowConfig([]),
    ".template.json": `${JSON.stringify({ templateRevision: one })}\n`,
    "src/index.ts": "export const one = 1;\n",
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  const hooks = folder("fallow-gate-hooks-");
  writeExecutable(
    hooks,
    "pre-commit",
    `exec bun --no-install ${JSON.stringify(gateScript)} --staged`,
  );
  git(root, "config", "core.hooksPath", hooks);
  write(
    root,
    ".template.json",
    `${JSON.stringify({ templateRevision: two })}\n`,
  );
  write(root, ".fallowrc.json", fallowConfig([".turbo/**"]));
  git(root, "add", "--", ".template.json", ".fallowrc.json");
  return root;
}

function messageFile(message: string): string {
  const path = join(folder("fallow-gate-message-"), "message");
  writeFileSync(path, `${message}\n`);
  return path;
}

function shell(command: string): { code: number; output: string } {
  const ran = Bun.spawnSync(["sh", "-c", command], {
    env: withoutUpgradeAllowance(),
    stdout: "pipe",
    stderr: "pipe",
    timeout: shellMilliseconds,
    killSignal: "SIGKILL",
  });
  if (ran.exitedDueToTimeout)
    throw new Error(`${command} did not exit within ${shellMilliseconds} ms.`);
  return {
    code: ran.exitCode,
    output: `${ran.stdout.toString()}${ran.stderr.toString()}`,
  };
}

async function gate(root: string) {
  return await runFallowGate([], root, () => {}, withoutUpgradeAllowance());
}

test(
  "apply's commit command passes the commit hook and the gate with the template-added patterns",
  async () => {
    const root = stagedUpgrade();
    const kept = messageFile(
      `${subject}\n\nFallow skip list changes:\n- adds \`.turbo/**\` to Fallow's skip list`,
    );
    const committed = shell(
      templateUpgradeCommitCommand(root, kept, [".turbo/**"]),
    );
    expect(committed.code, committed.output).toBe(0);
    expect(git(root, "log", "-1", "--format=%B")).toContain(
      "Fallow skip list changes:\n- adds `.turbo/**` to Fallow's skip list",
    );
    const gated = await gate(root);
    expect(gated.code, `${gated.stderr}${gated.stdout}`).toBe(0);
  },
  shellMilliseconds,
);

test(
  "the same hand commit without the skip list section fails the hook and the gate",
  async () => {
    const root = stagedUpgrade();
    const lost = messageFile(subject);
    const refused = shell(`git -C ${root} commit -F ${lost}`);
    expect(refused.code, refused.output).not.toBe(0);
    expect(refused.output).toContain(".turbo/**");
    const forced = shell(`git -C ${root} commit --no-verify -F ${lost}`);
    expect(forced.code, forced.output).toBe(0);
    const done = await gate(root);
    expect(done.code, `${done.stderr}${done.stdout}`).toBe(1);
    expect(done.stdout).toContain(".turbo/**");
  },
  shellMilliseconds,
);
