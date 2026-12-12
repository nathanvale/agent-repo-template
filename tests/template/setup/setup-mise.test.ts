import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { programsAddon } from "agent-cli-kernel/addons/programs";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { checkToolchain } from "../../../scripts/check-toolchain.ts";
import { createMiseAdapter } from "../../../scripts/mise-adapter.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { pathBoundary } from "../../../src/shared/programs.ts";
import { setupCommand } from "../../../src/setup/command.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import {
  installSkills,
  sessionFreeEnvironment,
  turboSettings,
} from "../../support/doctor-home.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
import {
  fakeMiseAdapter,
  isolatedMiseEnv,
  loadMiseContractRecording,
  readRealMiseToml,
  readRealToolchainPin,
} from "../../support/mise-fixture.ts";
import { runWithMiseVersionGate } from "../../support/mise-version-gate.ts";
import { runInFixture, setupFixture } from "../../support/setup-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

setDefaultTimeout(240_000);

const folder = ownedFolders();
const cleanup: string[] = [];
const everySkill = ["turborepo", "domain-modeling", "taxonomy-design"] as const;

afterAll(() => {
  for (const path of cleanup) rmSync(path, { recursive: true, force: true });
});

function readyHome(): string {
  const home = folder("setup-mise-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  return home;
}

function trackFixture(testScript = "echo passing") {
  const fixture = setupFixture(testScript);
  cleanup.push(fixture.root, fixture.stateHome);
  return fixture;
}

function withoutMisePath(): string {
  const bin = testFolder("no-mise-bin-");
  cleanup.push(bin);
  symlinkSync(process.execPath, join(bin, "bun"));
  const gitBin = Bun.which("git");
  if (gitBin !== null) symlinkSync(gitBin, join(bin, "git"));
  const envBin = Bun.which("env");
  if (envBin !== null) symlinkSync(envBin, join(bin, "env"));
  const shBin = Bun.which("sh");
  if (shBin !== null) symlinkSync(shBin, join(bin, "sh"));
  const nodeBin = Bun.which("node");
  if (nodeBin !== null) symlinkSync(nodeBin, join(bin, "node"));
  return bin;
}

function inProcessSetup(
  stateDir: string,
  mise: ReturnType<typeof fakeMiseAdapter>,
) {
  const state = stateAddon({ root: stateDir, report: pendingIdentity });
  const paths = pathBoundary();
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [
      pendingCommand(state, stateDir),
      setupCommand(
        state,
        stateDir,
        paths.parse,
        sessionFreeEnvironment({ TURBO_TELEMETRY_DISABLED: "1" }),
        { mise },
      ),
    ] as const,
    causes: cliCauses,
    state: state.descriptor,
    installedAddons: ["programs", "state"],
  });
  paths.bind(contract.boundary.path);
  return runInProcess(contract, {
    emergencyRecord: state.emergencyRecord,
    addons: { programs: programsAddon() },
  });
}

describe("M-AC-06 setup mise install, worktree, trust-free config, and missing mise", () => {
  test("setup on a PATH without mise warns naming install command and exits 0", async () => {
    const fixture = trackFixture();
    const ran = await runInFixture(
      fixture,
      ["setup", "--home", readyHome()],
      sessionFreeEnvironment({
        TURBO_TELEMETRY_DISABLED: "1",
        PATH: withoutMisePath(),
      }),
    );
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(0);
    expect(ran.stdout).toContain("Ready.");
    expect(ran.stdout).toContain("D1:");
    expect(ran.stdout).toContain("mise install --locked");
  });

  test("setup in a fresh clone and a new worktree with CI unset and empty MISE_STATE_DIR gives pinned Bun with no trust refusal and is idempotent", async () => {
    const fixture = trackFixture();
    const miseRoot = testFolder("mise-m-ac-06-");
    cleanup.push(miseRoot);
    const worktree = join(miseRoot, "wt");
    git(fixture.root, "worktree", "add", "-b", "wt-branch", worktree);
    symlinkSync(
      join(fixture.root, "node_modules"),
      join(worktree, "node_modules"),
    );

    const env = isolatedMiseEnv(miseRoot, process.env, {
      TURBO_TELEMETRY_DISABLED: "1",
    });

    const first = await runInFixture(
      fixture,
      ["setup", "--home", readyHome()],
      env,
    );
    expect(first.exitCode, `${first.stderr}${first.stdout}`).toBe(0);
    expect(first.stdout).toContain("Ready.");

    const realMise = createMiseAdapter();
    for (const dir of [fixture.root, worktree]) {
      const which = realMise.whichBun({ cwd: dir, env });
      expect(which.kind).toBe("ok");
      if (which.kind !== "ok") continue;
      expect(existsSync(which.path)).toBe(true);
      const ver = realMise.bunVersionAt(which.path, { cwd: dir, env });
      expect(ver).toEqual({ kind: "ok", version: readRealToolchainPin() });
    }

    const second = await runInFixture(
      fixture,
      ["setup", "--home", readyHome()],
      env,
    );
    expect(second.exitCode, `${second.stderr}${second.stdout}`).toBe(0);
    expect(second.stdout).toContain("Ready.");

    const wtSetup = await runInFixture(
      { root: worktree, stateHome: fixture.stateHome },
      ["setup", "--home", readyHome()],
      env,
    );
    expect(wtSetup.exitCode, `${wtSetup.stderr}${wtSetup.stdout}`).toBe(0);
    expect(wtSetup.stdout).toContain("Ready.");
  });

  test("positive control: adding [env] to mise.toml triggers mise trust refusal and fails copied check with D10", async () => {
    const dir = testFolder("mise-trust-control-");
    cleanup.push(dir);
    writeFileSync(
      join(dir, "mise.toml"),
      `${readRealMiseToml()}\n[env]\nTRUST_PROBE = "1"\n`,
    );
    const untrustedEnv = isolatedMiseEnv(dir);

    const findings = await checkToolchain({
      root: dir,
      env: untrustedEnv,
      includeWorkflows: false,
    });
    expect(findings.map((finding) => finding.id)).toEqual(["D10"]);

    const realMise = createMiseAdapter();
    await runWithMiseVersionGate(
      {
        mise: realMise,
        cwd: dir,
        env: isolatedMiseEnv(dir),
        ciEnv: process.env,
        recordedVersionOutput: loadMiseContractRecording().versionOutput,
      },
      () => {
        const which = realMise.whichBun({ cwd: dir, env: untrustedEnv });
        expect(which.kind).toBe("untrusted");
      },
    );
  });

  test("setup stations cover installed, already-present, failed, and timed-out via injected mise adapter", async () => {
    const fixture = trackFixture();
    const home = readyHome();

    async function runSetupWith(mise: ReturnType<typeof fakeMiseAdapter>) {
      const stateDir = testFolder("setup-inproc-state-");
      cleanup.push(stateDir);
      const state = stateAddon({ root: stateDir, report: pendingIdentity });
      const paths = pathBoundary();
      const contract = contractFor({
        cli: "bun-typescript-template",
        commands: [
          pendingCommand(state, stateDir),
          setupCommand(
            state,
            stateDir,
            paths.parse,
            sessionFreeEnvironment({ TURBO_TELEMETRY_DISABLED: "1" }),
            { mise },
          ),
        ] as const,
        causes: cliCauses,
        state: state.descriptor,
        installedAddons: ["programs", "state"],
      });
      paths.bind(contract.boundary.path);
      return await runInProcess(contract, {
        emergencyRecord: state.emergencyRecord,
        addons: { programs: programsAddon() },
      })(["setup", "--root", fixture.root, "--home", home]);
    }

    let installed = false;
    const ranInstall = await runSetupWith(
      fakeMiseAdapter({
        whichBun: { kind: "ok", path: "/fake/bun" },
        bunVersionAt: { kind: "ok", version: readRealToolchainPin() },
        installLocked: () => {
          installed = true;
          return Promise.resolve({ kind: "ok" });
        },
      }),
    );
    expect(ranInstall.kind === "envelope" ? ranInstall.exitCode : -1).toBe(0);
    expect(installed).toBe(false);

    const failedInstall = await runSetupWith(
      fakeMiseAdapter({
        whichBun: { kind: "exited", exitCode: 1, stderrFirstLine: "missing" },
        installLocked: {
          kind: "exited",
          exitCode: 1,
          stderrFirstLine: "checksum mismatch",
        },
      }),
    );
    expect(
      failedInstall.kind === "envelope" ? failedInstall.exitCode : -1,
    ).toBe(3);
    expect(
      failedInstall.kind === "envelope"
        ? failedInstall.envelope.result.causeCode
        : "",
    ).toBe("DOMAIN_SETUP_INSTALL_FAILED");

    const timedOutInstall = await runSetupWith(
      fakeMiseAdapter({
        whichBun: { kind: "exited", exitCode: 1, stderrFirstLine: "missing" },
        installLocked: {
          kind: "timed-out",
          command: "mise install --locked",
          limitMilliseconds: 100,
        },
      }),
    );
    expect(
      timedOutInstall.kind === "envelope" ? timedOutInstall.exitCode : -1,
    ).toBe(3);
    expect(
      timedOutInstall.kind === "envelope"
        ? timedOutInstall.envelope.result.causeCode
        : "",
    ).toBe("DOMAIN_SETUP_INSTALL_TIMED_OUT");

    let calls = 0;
    const customMise = fakeMiseAdapter({
      installLocked: () => {
        calls += 1;
        return Promise.resolve({ kind: "ok" });
      },
    });
    const freshInstall = await runSetupWith({
      ...customMise,
      whichBun: () =>
        calls === 0
          ? { kind: "exited", exitCode: 1, stderrFirstLine: "not installed" }
          : { kind: "ok", path: "/fake/bun" },
    });
    expect(freshInstall.kind === "envelope" ? freshInstall.exitCode : -1).toBe(
      0,
    );
    expect(calls).toBe(1);
  });

  test("a timed-out install leaves the effect pending and names the unknown transaction state", async () => {
    const fixture = trackFixture();
    const home = readyHome();
    const stateDir = testFolder("setup-timeout-pending-state-");
    cleanup.push(stateDir);
    const state = stateAddon({ root: stateDir, report: pendingIdentity });
    const paths = pathBoundary();
    const mise = fakeMiseAdapter({
      whichBun: { kind: "exited", exitCode: 1, stderrFirstLine: "missing" },
      installLocked: {
        kind: "timed-out",
        command: "mise install --locked",
        limitMilliseconds: 100,
      },
    });
    const contract = contractFor({
      cli: "bun-typescript-template",
      commands: [
        pendingCommand(state, stateDir),
        setupCommand(
          state,
          stateDir,
          paths.parse,
          sessionFreeEnvironment({ TURBO_TELEMETRY_DISABLED: "1" }),
          { mise },
        ),
      ] as const,
      causes: cliCauses,
      state: state.descriptor,
      installedAddons: ["programs", "state"],
    });
    paths.bind(contract.boundary.path);
    const run = runInProcess(contract, {
      emergencyRecord: state.emergencyRecord,
      addons: { programs: programsAddon() },
    });

    const timedOut = await run([
      "setup",
      "--root",
      fixture.root,
      "--home",
      home,
    ]);
    expect(timedOut.kind).toBe("envelope");
    if (timedOut.kind !== "envelope") return;
    expect(timedOut.exitCode, timedOut.envelope.message).toBe(3);
    expect(timedOut.envelope.result.causeCode).toBe(
      "DOMAIN_SETUP_INSTALL_TIMED_OUT",
    );
    expect(timedOut.envelope.result.transactionState).toBe("unknown");

    const pending = await run(["pending"]);
    expect(pending.kind).toBe("envelope");
    if (pending.kind !== "envelope") return;
    expect(pending.exitCode, pending.envelope.message).toBe(0);
    expect(pending.envelope.message).toContain("1 unfinished change");
    expect(pending.envelope.result.data).toMatchObject({
      unfinished: [
        {
          commandIdentity: "bun-typescript-template.setup",
          effects: ["mise.install-locked"],
        },
      ],
    });
  });

  test("a second setup run supersedes a timed-out unresolved case once the lease is free", async () => {
    const fixture = trackFixture();
    const args = ["setup", "--root", fixture.root, "--home", readyHome()];
    const stateDir = testFolder("setup-supersede-state-");
    cleanup.push(stateDir);
    const timedOutRun = inProcessSetup(
      stateDir,
      fakeMiseAdapter({
        whichBun: { kind: "exited", exitCode: 1, stderrFirstLine: "missing" },
        installLocked: {
          kind: "timed-out",
          command: "mise install --locked",
          limitMilliseconds: 100,
        },
      }),
    );

    const first = await timedOutRun(args);
    expect(first).toMatchObject({
      kind: "envelope",
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_SETUP_INSTALL_TIMED_OUT",
          transactionState: "unknown",
        },
      },
    });

    const listed = await timedOutRun(["pending"]);
    expect(listed.kind).toBe("envelope");
    if (listed.kind !== "envelope") return;
    const unfinished: unknown = Reflect.get(
      Object(listed.envelope.result.data),
      "unfinished",
    );
    const operationId: unknown = Reflect.get(
      Object(Reflect.get(Object(unfinished), 0)),
      "operationId",
    );
    expect(typeof operationId).toBe("string");

    let installCalls = 0;
    const baseRetryMise = fakeMiseAdapter({
      installLocked: () => {
        installCalls += 1;
        return Promise.resolve({ kind: "ok" });
      },
    });
    const retryRun = inProcessSetup(stateDir, {
      ...baseRetryMise,
      whichBun: () =>
        installCalls === 0
          ? { kind: "exited", exitCode: 1, stderrFirstLine: "not installed" }
          : { kind: "ok", path: "/fake/bun" },
    });
    const second = await retryRun(args);
    expect(second).toMatchObject({
      kind: "envelope",
      exitCode: 0,
      envelope: {
        result: {
          causeCode: "SUCCESS_COMPLETED",
          superseded: [operationId],
          data: { install: "installed" },
        },
      },
    });
    expect(installCalls).toBe(1);

    expect(await retryRun(["pending"])).toMatchObject({
      kind: "envelope",
      envelope: { result: { data: { unfinished: [] } } },
    });
  });

  test("a second setup run while the first run's lease is live still refuses as held", async () => {
    const fixture = trackFixture();
    const args = ["setup", "--root", fixture.root, "--home", readyHome()];
    const stateDir = testFolder("setup-held-state-");
    cleanup.push(stateDir);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let installCalls = 0;
    const baseFirstMise = fakeMiseAdapter({
      installLocked: async () => {
        installCalls += 1;
        entered.resolve();
        await release.promise;
        return { kind: "ok" };
      },
    });
    const firstRun = inProcessSetup(stateDir, {
      ...baseFirstMise,
      whichBun: () =>
        installCalls === 0
          ? { kind: "exited", exitCode: 1, stderrFirstLine: "not installed" }
          : { kind: "ok", path: "/fake/bun" },
    });
    const firstPromise = firstRun(args);

    try {
      await entered.promise;
      const second = await inProcessSetup(stateDir, fakeMiseAdapter())(args);
      expect(second).toMatchObject({
        kind: "envelope",
        exitCode: 3,
        envelope: {
          result: {
            causeCode: "DOMAIN_SETUP_HELD",
            handoff: { owner: "human" },
          },
        },
      });
      if (second.kind === "envelope")
        expect(second.envelope.result.repairAction).toContain(
          "bun run pending",
        );
    } finally {
      release.resolve();
    }

    expect(await firstPromise).toMatchObject({
      kind: "envelope",
      exitCode: 0,
      envelope: { result: { causeCode: "SUCCESS_COMPLETED" } },
    });
  });
});
