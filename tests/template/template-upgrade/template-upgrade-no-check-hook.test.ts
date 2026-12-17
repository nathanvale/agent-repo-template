import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git, gitEnv, inherited } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateLintChange,
  invokeTemplateUpgradeMain,
  writeScriptedBun,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const output = (run: { stderr: string; stdout: string }) =>
  `${run.stderr}${run.stdout}`;

const BUN_INSTALL_WRITES_BIOME = `#!/bin/sh
echo "$*" >> __LEDGER__
if [ "$1" = "install" ]; then
  mkdir -p node_modules/.bin
  printf '#!/bin/sh\\nexit 0\\n' > node_modules/.bin/biome
  chmod +x node_modules/.bin/biome
  exit 0
fi
exec ${JSON.stringify(process.execPath)} "$@"
`;

function installHook(repo: string, body: string): void {
  const hooks = folder("upgrade-hooks-");
  const hook = join(hooks, "pre-commit");
  writeFileSync(hook, `#!/bin/sh\n${body}`);
  chmodSync(hook, 0o755);
  git(repo, "config", "core.hooksPath", hooks);
}

const NEEDS_NODE_MODULES = `if [ ! -x node_modules/.bin/biome ]; then
  echo "pre-commit: node_modules/.bin/biome is missing. Repair: run bun install --frozen-lockfile, then commit again." >&2
  exit 1
fi
`;

async function upgradeFixture(name: string) {
  const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
  const repo = await bootstrapGeneratedRepository(
    folder,
    templateClone,
    baseCommit,
    name,
  );
  const targetCommit = commitTemplateLintChange(templateClone);
  const { ledger, env } = writeScriptedBun(
    folder,
    "installing-bun-",
    BUN_INSTALL_WRITES_BIOME,
  );
  return { templateClone, baseCommit, repo, targetCommit, ledger, env };
}

test(
  "apply --no-check runs bun install before the commit, so a pre-commit hook that needs node_modules lets the upgrade commit",
  async () => {
    const { templateClone, baseCommit, repo, targetCommit, ledger, env } =
      await upgradeFixture("no-check-hook-app");
    installHook(repo, NEEDS_NODE_MODULES);
    const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
    const run = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      [
        "apply",
        "--repository",
        repo,
        "--to",
        targetCommit,
        "--no-check",
        "--json",
      ],
      { templateRoot: templateClone, env },
    );
    expect(run.exitCode, output(run)).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      status: "applied",
      branch,
      steps: [
        { command: "bun install", ran: true, outcome: "passed" },
        {
          command: "bun run check",
          ran: false,
          outcome: "skipped",
          reason: "--no-check",
        },
      ],
    });
    expect(git(repo, "log", "-1", "--format=%s", branch)).toBe(
      `Upgrade template ${baseCommit.slice(0, 7)} to ${targetCommit.slice(0, 7)}`,
    );
    const calls = readFileSync(ledger, "utf8").trim().split("\n");
    expect(calls.filter((call) => call.startsWith("install"))).toHaveLength(1);
    expect(calls).not.toContain("run check");
  },
  processWatchdog(2),
);

function commitTemplateFallowSkipPattern(templateClone: string): string {
  const fallowPath = join(
    templateClone,
    "generated-repository/settings/.fallowrc.json",
  );
  writeFileSync(
    fallowPath,
    readFileSync(fallowPath, "utf8").replace(
      '    "scripts/process-runner.ts",',
      '    "scripts/process-runner.ts",\n    ".turbo/**",',
    ),
  );
  git(
    templateClone,
    "add",
    "--",
    "generated-repository/settings/.fallowrc.json",
  );
  git(templateClone, "commit", "--quiet", "-m", "add .turbo/** to Fallow");
  return git(templateClone, "rev-parse", "HEAD");
}

test(
  "a commit a pre-commit hook refuses names a Repair that works: fix in the kept worktree, run its commit command with the Fallow skip list, then rerun apply",
  async () => {
    const { templateClone, baseCommit, repo, env } = await upgradeFixture(
      "no-check-hook-refused-app",
    );
    const targetCommit = commitTemplateFallowSkipPattern(templateClone);
    const allow = join(folder("hook-allow-"), "allow");
    installHook(
      repo,
      `if [ ! -f ${JSON.stringify(allow)} ]; then
  echo "pre-commit: planted hook refusal" >&2
  exit 1
fi
if [ -z "\${TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS:-}" ]; then
  echo "pre-commit: the Fallow skip list is missing" >&2
  exit 1
fi
`,
    );
    const worktree = join(
      repo,
      ".worktrees",
      `template-upgrade-${targetCommit.slice(0, 7)}`,
    );
    const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const args = [
      "apply",
      "--repository",
      repo,
      "--to",
      targetCommit,
      "--no-check",
    ];
    const runtime = { templateRoot: templateClone, env };

    const refused = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      args,
      runtime,
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain("planted hook refusal");
    expect(existsSync(worktree)).toBe(true);
    const repair =
      /\nRepair: fix what the error names in (\S+) \(its hooks run with node_modules installed\) and stage the fix with git add, then commit there with (.+) and rerun the same upgrade apply command, which creates the branch from that commit\. See https:\/\/\S+\/docs\/template-upgrade\.md#when-a-commit-hook-refuses-the-upgrade-commit\n/.exec(
        refused.stderr,
      );
    expect(repair?.[1], refused.stderr).toBe(worktree);
    const commitCommand = repair?.[2] ?? "";

    writeFileSync(allow, "1\n");
    const followed = await spawnBounded(["sh", "-c", commitCommand], {
      env: { ...inherited(), ...gitEnv },
    });
    expect(followed.exit, followed.stderr).toBe(0);
    const committed = git(worktree, "rev-parse", "HEAD");
    const rerun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      [...args, "--json"],
      runtime,
    );
    expect(rerun.exitCode, output(rerun)).toBe(0);
    expect(JSON.parse(rerun.stdout)).toMatchObject({
      status: "applied",
      branch,
      commit: committed,
    });
    expect(git(repo, "rev-parse", branch)).toBe(committed);
    expect(git(repo, "log", "-1", "--format=%B", branch)).toContain(
      "- adds `.turbo/**` to Fallow's skip list",
    );
    expect(existsSync(worktree)).toBe(false);
  },
  processWatchdog(2),
);

const GIT_IDENTITY_KEYS = new Set([
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
]);

function withoutGitIdentity(env: Record<string, string | undefined>) {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !GIT_IDENTITY_KEYS.has(key)),
  );
}

test(
  "with no Git identity configured, the hook Repair's commit command carries apply's identity fallback, so following it commits",
  async () => {
    const fixture = await upgradeFixture("no-identity-hook-app");
    const { templateClone, repo, targetCommit } = fixture;
    const env = withoutGitIdentity(fixture.env);
    git(repo, "config", "user.useConfigOnly", "true");
    const allow = join(folder("hook-allow-"), "allow");
    installHook(
      repo,
      `if [ ! -f ${JSON.stringify(allow)} ]; then
  echo "pre-commit: planted hook refusal" >&2
  exit 1
fi
`,
    );
    const refused = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      ["apply", "--repository", repo, "--to", targetCommit, "--no-check"],
      { templateRoot: templateClone, env },
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain("planted hook refusal");
    const commitCommand =
      / then commit there with (.+) and rerun the same upgrade apply command/.exec(
        refused.stderr,
      )?.[1] ?? "";

    writeFileSync(allow, "1\n");
    const followed = await spawnBounded(["sh", "-c", commitCommand], {
      env: withoutGitIdentity({ ...inherited(), ...gitEnv }),
    });
    expect(followed.exit, followed.stderr).toBe(0);
    expect(commitCommand, refused.stderr).toContain(
      "-c user.name=template-upgrade -c user.email=template-upgrade@local commit",
    );
  },
  processWatchdog(2),
);
