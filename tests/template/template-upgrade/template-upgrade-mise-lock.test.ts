import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  createMiseAdapter,
  LOCK_COMMAND,
} from "../../../scripts/mise-adapter.ts";
import {
  checkToolchain,
  readToolchain,
} from "../../../scripts/check-toolchain.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import {
  fakeMiseAdapter,
  miseTomlWithBun,
  readRealMiseLock,
  readRealMiseToml,
} from "../../support/mise-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];
const folder = ownedFolders();
const capture = streamWrites();

afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

async function createUpgradePair() {
  const { templateClone } = cloneTemplateAtHead(folder);
  const oldToml = miseTomlWithBun(readRealMiseToml(), "1.4.4");
  const { sha: baseCommit } = commitIn(templateClone, "base mise 1.4.4", {
    "mise.toml": oldToml,
  });

  const repo = await bootstrapGeneratedRepository(
    folder,
    templateClone,
    baseCommit,
    "consumer",
  );
  mkdirSync(join(repo, ".config"), { recursive: true });
  const localConfig = '[tools]\njq = "1.7"\n';
  const localLock = '[tools.jq]\nversion = "1.7"\n';
  commitIn(repo, "add local config mise.toml", {
    ".config/mise.toml": localConfig,
    ".config/mise.lock": localLock,
  });

  const nextToml = readRealMiseToml();
  const nextLock = readRealMiseLock();
  const { sha: targetCommit } = commitIn(templateClone, "bump mise 1.4.5", {
    "mise.toml": nextToml,
    "mise.lock": nextLock,
  });

  return {
    templateClone,
    repo,
    baseCommit,
    targetCommit,
    localConfig,
    localLock,
    nextLock,
  };
}

describe("MiseAdapter.lockBun", () => {
  test("runs mise lock bun with required platforms via startChild and classifies ok, exited, missing, and timed-out", async () => {
    const dir = testFolder("mise-lock-bun-adapter-");
    folders.push(dir);
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const fakeMise = join(bin, "mise");
    const argsLog = join(dir, "args.txt");

    writeFileSync(
      fakeMise,
      `#!/bin/sh\nprintf '%s\\n' "$*" > ${JSON.stringify(argsLog)}\nexit 0\n`,
    );
    chmodSync(fakeMise, 0o755);
    const adapter = createMiseAdapter();
    const ok = await adapter.lockBun({
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    expect(ok).toEqual({ kind: "ok" });
    expect(readFileSync(argsLog, "utf8").trim()).toBe(
      "lock bun --platform linux-x64,linux-arm64,macos-arm64",
    );

    writeFileSync(
      fakeMise,
      "#!/bin/sh\necho 'lock registry failed' >&2\nexit 1\n",
    );
    chmodSync(fakeMise, 0o755);
    const exited = await adapter.lockBun({
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    expect(exited).toEqual({
      kind: "exited",
      exitCode: 1,
      stderrFirstLine: "lock registry failed",
    });

    const missing = await adapter.lockBun({
      cwd: dir,
      env: { PATH: join(dir, "empty-bin") },
    });
    expect(missing).toEqual({ kind: "missing" });

    writeFileSync(fakeMise, "#!/bin/sh\nsleep 5\n");
    chmodSync(fakeMise, 0o755);
    const timedOut = await adapter.lockBun({
      cwd: dir,
      env: { PATH: `${bin}:/usr/bin:/bin` },
      timeoutMilliseconds: 150,
    });
    expect(timedOut.kind).toBe("timed-out");
    if (timedOut.kind === "timed-out")
      expect(timedOut.command).toBe(LOCK_COMMAND);
  });
});

describe("Template upgrade mise.lock regeneration (#338)", () => {
  test(
    "positive control: merges mise.toml cleanly, regenerates mise.lock passing check, and leaves .config/mise.toml untouched",
    async () => {
      const fixture = await createUpgradePair();
      const env = templateUpgradeEnv();
      const stubCheckPkg = JSON.parse(
        readFileSync(join(fixture.repo, "package.json"), "utf8"),
      ) as { scripts: Record<string, string> };
      stubCheckPkg.scripts.check = "true";
      commitIn(fixture.repo, "fast check script", {
        "package.json": `${JSON.stringify(stubCheckPkg, null, 2)}\n`,
      });

      let lockCalls = 0;
      const mise = fakeMiseAdapter({
        lockBun: () => {
          lockCalls += 1;
          const worktree = join(
            fixture.repo,
            ".worktrees",
            `template-upgrade-${fixture.targetCommit.slice(0, 7)}`,
          );
          if (existsSync(worktree)) {
            writeFileSync(join(worktree, "mise.lock"), fixture.nextLock);
          }
          return Promise.resolve({ kind: "ok" });
        },
      });

      const run = await invokeTemplateUpgradeMain(
        capture(process.stdout),
        capture(process.stderr),
        [
          "apply",
          "--repository",
          fixture.repo,
          "--to",
          fixture.targetCommit,
          "--json",
        ],
        { templateRoot: fixture.templateClone, env, mise },
      );
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(0);
      expect(lockCalls).toBe(1);

      const parsed = JSON.parse(run.stdout) as {
        readonly status: string;
        readonly branch: string;
        readonly steps: readonly {
          readonly command: string;
          readonly ran: boolean;
          readonly outcome: string;
        }[];
      };
      expect(parsed.status).toBe("applied");
      expect(parsed.steps).toContainEqual({
        command: LOCK_COMMAND,
        ran: true,
        outcome: "passed",
      });

      const upgradedMiseToml = git(
        fixture.repo,
        "show",
        `${parsed.branch}:mise.toml`,
      );
      const upgradedConfig = readToolchain({ miseToml: upgradedMiseToml });
      expect(upgradedConfig.ok).toBe(true);
      if (upgradedConfig.ok) expect<string>(upgradedConfig.pin).toBe("1.4.5");

      const upgradedLocalConfig = git(
        fixture.repo,
        "show",
        `${parsed.branch}:.config/mise.toml`,
      );
      expect(upgradedLocalConfig).toBe(fixture.localConfig.trim());
      const upgradedLocalLock = git(
        fixture.repo,
        "show",
        `${parsed.branch}:.config/mise.lock`,
      );
      expect(upgradedLocalLock).toBe(fixture.localLock.trim());

      const checkDir = testFolder("upgrade-mise-lock-check-");
      folders.push(checkDir);
      writeFileSync(join(checkDir, "mise.toml"), upgradedMiseToml);
      writeFileSync(
        join(checkDir, "mise.lock"),
        git(fixture.repo, "show", `${parsed.branch}:mise.lock`),
      );
      const findings = await checkToolchain({
        root: checkDir,
        mise: fakeMiseAdapter(),
        includeWorkflows: false,
        includeSupportFloor: false,
      });
      expect(findings).toEqual([]);
    },
    processWatchdog(4),
  );

  test(
    "negative control: missing mise refuses in upgrade plan naming install step",
    async () => {
      const fixture = await createUpgradePair();
      const run = await invokeTemplateUpgradeMain(
        capture(process.stdout),
        capture(process.stderr),
        ["plan", "--repository", fixture.repo, "--to", fixture.targetCommit],
        {
          templateRoot: fixture.templateClone,
          env: templateUpgradeEnv(),
          mise: fakeMiseAdapter({ version: { kind: "missing" } }),
        },
      );
      expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(1);
      expect(run.stderr).toContain("D1u");
      expect(run.stderr).toContain("install mise");
    },
    processWatchdog(3),
  );

  test(
    "negative control: consumer ahead on bun conflicts in plan naming both versions and skips mise lock in apply",
    async () => {
      const fixture = await createUpgradePair();
      const aheadToml = miseTomlWithBun(readRealMiseToml(), "1.4.6");
      commitIn(fixture.repo, "consumer ahead on bun 1.4.6", {
        "mise.toml": aheadToml,
      });

      const env = templateUpgradeEnv();
      const planRun = await invokeTemplateUpgradeMain(
        capture(process.stdout),
        capture(process.stderr),
        [
          "plan",
          "--repository",
          fixture.repo,
          "--to",
          fixture.targetCommit,
          "--json",
        ],
        {
          templateRoot: fixture.templateClone,
          env,
          mise: fakeMiseAdapter(),
        },
      );
      expect(planRun.exitCode, `${planRun.stderr}\n${planRun.stdout}`).toBe(0);
      const plan = JSON.parse(planRun.stdout) as {
        readonly status: string;
        readonly conflicts: readonly string[];
        readonly predictedRefusals?: readonly {
          readonly message: string;
          readonly repair: string;
        }[];
      };
      expect(plan.status).toBe("conflicts");
      expect(plan.conflicts).toContain("mise.toml");
      const refusal = plan.predictedRefusals?.find((item) =>
        item.message.includes("D16"),
      );
      expect(refusal).toBeDefined();
      expect(refusal?.message).toContain("1.4.6");
      expect(refusal?.message).toContain("1.4.5");
      expect(refusal?.repair).toContain(LOCK_COMMAND);

      let lockCalls = 0;
      const applyRun = await invokeTemplateUpgradeMain(
        capture(process.stdout),
        capture(process.stderr),
        [
          "apply",
          "--repository",
          fixture.repo,
          "--to",
          fixture.targetCommit,
          "--json",
        ],
        {
          templateRoot: fixture.templateClone,
          env,
          mise: fakeMiseAdapter({
            lockBun: () => {
              lockCalls += 1;
              return Promise.resolve({ kind: "ok" });
            },
          }),
        },
      );
      expect(applyRun.exitCode, `${applyRun.stderr}\n${applyRun.stdout}`).toBe(
        2,
      );
      expect(lockCalls).toBe(0);
      const applied = JSON.parse(applyRun.stdout) as {
        readonly status: string;
        readonly steps: readonly {
          readonly command: string;
          readonly ran: boolean;
          readonly outcome: string;
          readonly reason?: string;
        }[];
      };
      expect(applied.status).toBe("conflicts");
      expect(applied.steps).toContainEqual({
        command: LOCK_COMMAND,
        ran: false,
        outcome: "skipped",
        reason: "mise.toml conflicted",
      });
    },
    processWatchdog(4),
  );

  test(
    "negative control: failed mise lock reports its own failed step and Repair",
    async () => {
      const fixture = await createUpgradePair();
      const applyRun = await invokeTemplateUpgradeMain(
        capture(process.stdout),
        capture(process.stderr),
        ["apply", "--repository", fixture.repo, "--to", fixture.targetCommit],
        {
          templateRoot: fixture.templateClone,
          env: templateUpgradeEnv(),
          mise: fakeMiseAdapter({
            lockBun: {
              kind: "exited",
              exitCode: 1,
              stderrFirstLine: "checksum service unavailable",
            },
          }),
        },
      );
      expect(
        applyRun.exitCode,
        `${applyRun.stderr}\n${applyRun.stdout}`,
      ).not.toBe(0);
      expect(applyRun.stdout).toContain(LOCK_COMMAND);
      expect(applyRun.stdout).toContain("D19");
      expect(applyRun.stdout).toContain("Repair:");
    },
    processWatchdog(4),
  );

  test(
    "apply --no-check still regenerates mise.lock when mise.toml bumps Bun and refuses if mise lock fails",
    async () => {
      const fixture = await createUpgradePair();
      const env = templateUpgradeEnv();
      const failRun = await invokeTemplateUpgradeMain(
        capture(process.stdout),
        capture(process.stderr),
        [
          "apply",
          "--repository",
          fixture.repo,
          "--to",
          fixture.targetCommit,
          "--no-check",
        ],
        {
          templateRoot: fixture.templateClone,
          env,
          mise: fakeMiseAdapter({
            lockBun: {
              kind: "exited",
              exitCode: 1,
              stderrFirstLine: "registry down",
            },
          }),
        },
      );
      expect(failRun.exitCode, `${failRun.stderr}\n${failRun.stdout}`).not.toBe(
        0,
      );
      expect(failRun.stdout).toContain("D19");
      expect(failRun.stdout).toContain("Repair:");

      const passFixture = await createUpgradePair();
      let lockCalls = 0;
      const passRun = await invokeTemplateUpgradeMain(
        capture(process.stdout),
        capture(process.stderr),
        [
          "apply",
          "--repository",
          passFixture.repo,
          "--to",
          passFixture.targetCommit,
          "--no-check",
          "--json",
        ],
        {
          templateRoot: passFixture.templateClone,
          env,
          mise: fakeMiseAdapter({
            lockBun: () => {
              lockCalls += 1;
              const worktree = join(
                passFixture.repo,
                ".worktrees",
                `template-upgrade-${passFixture.targetCommit.slice(0, 7)}`,
              );
              if (existsSync(worktree)) {
                writeFileSync(
                  join(worktree, "mise.lock"),
                  passFixture.nextLock,
                );
              }
              return Promise.resolve({ kind: "ok" });
            },
          }),
        },
      );
      expect(passRun.exitCode, `${passRun.stderr}\n${passRun.stdout}`).toBe(0);
      expect(lockCalls).toBe(1);
      const parsed = JSON.parse(passRun.stdout) as {
        readonly status: string;
        readonly branch: string;
        readonly steps: readonly {
          readonly command: string;
          readonly ran: boolean;
          readonly outcome: string;
        }[];
      };
      expect(parsed.status).toBe("applied");
      expect(parsed.steps).toContainEqual({
        command: LOCK_COMMAND,
        ran: true,
        outcome: "passed",
      });
      const checkDir = testFolder("upgrade-no-check-mise-lock-");
      folders.push(checkDir);
      writeFileSync(
        join(checkDir, "mise.toml"),
        git(passFixture.repo, "show", `${parsed.branch}:mise.toml`),
      );
      writeFileSync(
        join(checkDir, "mise.lock"),
        git(passFixture.repo, "show", `${parsed.branch}:mise.lock`),
      );
      expect(
        await checkToolchain({
          root: checkDir,
          mise: fakeMiseAdapter(),
          includeWorkflows: false,
          includeSupportFloor: false,
        }),
      ).toEqual([]);
    },
    processWatchdog(4),
  );
});
