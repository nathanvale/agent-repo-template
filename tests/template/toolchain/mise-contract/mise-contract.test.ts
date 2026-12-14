import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkToolchain } from "../../../../scripts/check-toolchain.ts";
import {
  createMiseAdapter,
  type LockCheckEntry,
  type MiseAdapter,
  parseMiseVersionOutput,
} from "../../../../scripts/mise-adapter.ts";
import {
  fakeMiseAdapter,
  isolatedMiseEnv,
  loadMiseContractRecording,
  miseLockWithoutChecksums,
  miseLockWithoutPlatform,
  mismatchedBunVersion,
  miseTomlWithBun,
  readRealMiseLock,
  readRealMiseToml,
  readRealToolchainPin,
  writeFixtureFiles,
} from "../../../support/mise-fixture.ts";
import { testFolder } from "../../../support/test-folder.ts";
import { runWithMiseVersionGate } from "../../../support/mise-version-gate.ts";
import { recordMiseContract } from "./record-mise-contract.ts";

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function fixtureFolder(files: Readonly<Record<string, string>>): string {
  const dir = testFolder("mise-contract-");
  folders.push(dir);
  writeFixtureFiles(dir, files);
  return dir;
}

function summarizeEntries(entries: readonly LockCheckEntry[]) {
  return entries.map((entry) => ({
    tool: entry.tool,
    version: entry.version,
    platform: entry.platform,
    provenance: entry.provenance,
    problems: entry.problems,
  }));
}

describe("mise contract (real mise vs recorded fake)", () => {
  const realMise = createMiseAdapter();
  const recorded = loadMiseContractRecording();
  const realToml = readRealMiseToml();
  const realLock = readRealMiseLock();

  test("isolatedMiseEnv builds from the allowlist and drops inherited MISE_* and CI/runner variables", () => {
    const dir = fixtureFolder({});
    const previousValues = {
      MISE_INSTALLS_DIR: process.env.MISE_INSTALLS_DIR,
      MISE_GLOBAL_CONFIG_FILE: process.env.MISE_GLOBAL_CONFIG_FILE,
      GITHUB_ACTIONS: process.env.GITHUB_ACTIONS,
      CI: process.env.CI,
      RUNNER_OS: process.env.RUNNER_OS,
    };
    process.env.MISE_INSTALLS_DIR = "/host/mise/installs";
    process.env.MISE_GLOBAL_CONFIG_FILE = "/host/mise/config.toml";
    process.env.GITHUB_ACTIONS = "true";
    process.env.CI = "true";
    process.env.RUNNER_OS = "Linux";
    try {
      const fromParent = isolatedMiseEnv(dir);
      expect(fromParent.MISE_INSTALLS_DIR).toBeUndefined();
      expect(fromParent.MISE_GLOBAL_CONFIG_FILE).toBeUndefined();
      expect(fromParent.GITHUB_ACTIONS).toBeUndefined();
      expect(fromParent.CI).toBeUndefined();
      expect(fromParent.RUNNER_OS).toBeUndefined();

      const binPath = join(dir, "bin");
      const fromBase = isolatedMiseEnv(dir, {
        PATH: binPath,
        MISE_INSTALLS_DIR: join(dir, "base-installs"),
        MISE_GLOBAL_CONFIG_FILE: join(dir, "base-config.toml"),
        MISE_ENV: "production",
        GITHUB_ACTIONS: "true",
        GITHUB_WORKFLOW: "check",
        CI: "true",
        RUNNER_OS: "Linux",
        RUNNER_TEMP: join(dir, "runner"),
        UNLISTED_HOST_VAR: "leaked",
      });
      expect(fromBase.PATH).toBe(binPath);
      expect(fromBase.MISE_INSTALLS_DIR).toBeUndefined();
      expect(fromBase.MISE_GLOBAL_CONFIG_FILE).toBeUndefined();
      expect(fromBase.MISE_ENV).toBeUndefined();
      expect(fromBase.GITHUB_ACTIONS).toBeUndefined();
      expect(fromBase.GITHUB_WORKFLOW).toBeUndefined();
      expect(fromBase.CI).toBeUndefined();
      expect(fromBase.RUNNER_OS).toBeUndefined();
      expect(fromBase.RUNNER_TEMP).toBeUndefined();
      expect(fromBase.UNLISTED_HOST_VAR).toBeUndefined();
      expect(Object.keys(fromBase).sort()).toEqual([
        "MISE_CACHE_DIR",
        "MISE_CONFIG_DIR",
        "MISE_DATA_DIR",
        "MISE_STATE_DIR",
        "PATH",
      ]);

      const allowlisted = {
        PATH: binPath,
        HOME: join(dir, "home"),
        LANG: "C.UTF-8",
        TMPDIR: join(dir, "tmp"),
        USER: "tester",
        SHELL: "/bin/sh",
      };
      const dropped = [
        "CI",
        "GITHUB_ACTIONS",
        "GITHUB_RUN_ID",
        "RUNNER_OS",
        "RUNNER_ARCH",
        "MISE_ENV",
        "MISE_TRUSTED_CONFIG_PATHS",
        "RANDOM_HOST_FLAG",
      ] as const;
      for (const droppedKey of dropped) {
        const result = isolatedMiseEnv(
          dir,
          { ...allowlisted, [droppedKey]: "1" },
          { TURBO_TELEMETRY_DISABLED: "1" },
        );
        expect(result[droppedKey]).toBeUndefined();
        for (const [key, value] of Object.entries(allowlisted))
          expect(result[key]).toBe(value);
        expect(result.TURBO_TELEMETRY_DISABLED).toBe("1");
      }
    } finally {
      for (const [key, value] of Object.entries(previousValues)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("real mise is installed and reports a parseable version matching the contract", async () => {
    const dir = fixtureFolder({ "mise.toml": realToml, "mise.lock": realLock });
    const recordedVersion = parseMiseVersionOutput(recorded.versionOutput);
    expect(recordedVersion.ok).toBe(true);
    await runWithMiseVersionGate(
      {
        mise: realMise,
        cwd: dir,
        env: isolatedMiseEnv(dir),
        ciEnv: process.env,
        recordedVersionOutput: recorded.versionOutput,
      },
      (installedVersion) => {
        if (recordedVersion.ok)
          expect(installedVersion).toBe(recordedVersion.version);
      },
    );
  });

  const cases: readonly (readonly [
    string,
    keyof typeof recorded.locks,
    string,
    string,
    readonly string[],
  ])[] = [
    ["good lock passes", "good", realToml, realLock, []],
    [
      "mismatched Bun version fails with D8",
      "mismatched",
      miseTomlWithBun(realToml, mismatchedBunVersion(readRealToolchainPin())),
      realLock,
      ["D8"],
    ],
    [
      "missing macos-arm64 platform fails with D9",
      "missingPlatform",
      realToml,
      miseLockWithoutPlatform(realLock, "macos-arm64"),
      ["D9"],
    ],
    [
      "missing checksum fails with D9 on every row mise lock --check reports",
      "missingChecksum",
      realToml,
      miseLockWithoutChecksums(realLock),
      ["D9", "D9", "D9", "D9", "D9", "D9", "D9"],
    ],
  ];

  test.each(cases)(
    "%s: real mise matches recorded output and both adapters produce identical findings",
    async (_label, key, toml, lock, expectedIds) => {
      const dir = fixtureFolder({ "mise.toml": toml, "mise.lock": lock });
      const env = isolatedMiseEnv(dir);
      const fakeMise: MiseAdapter = fakeMiseAdapter({
        checkLock: { kind: "ok", entries: recorded.locks[key] },
      });
      const fakeFindings = await checkToolchain({
        root: dir,
        env,
        mise: fakeMise,
        includeWorkflows: false,
        includeSupportFloor: false,
      });
      expect<readonly string[]>(
        fakeFindings.map((finding) => finding.id),
      ).toEqual(expectedIds);

      await runWithMiseVersionGate(
        {
          mise: realMise,
          cwd: dir,
          env,
          ciEnv: process.env,
          recordedVersionOutput: recorded.versionOutput,
        },
        async () => {
          const realCheck = realMise.checkLock({ cwd: dir, env });
          expect(realCheck.kind).toBe("ok");
          if (realCheck.kind !== "ok") return;
          expect(summarizeEntries(realCheck.entries)).toEqual(
            summarizeEntries(recorded.locks[key]),
          );
          const realFindings = await checkToolchain({
            root: dir,
            env,
            mise: realMise,
            includeWorkflows: false,
            includeSupportFloor: false,
          });
          expect(fakeFindings).toEqual(realFindings);
        },
      );
    },
  );

  test("T2 the recorded good run names seven bun rows, each with its own recorded missing-row run", () => {
    const rows = recorded.locks.good.flatMap((entry) =>
      entry.tool === "bun" && entry.platform !== null ? [entry.platform] : [],
    );
    expect(Object.keys(recorded.missingRows)).toEqual(rows);
    expect(rows).toEqual([
      "linux-arm64",
      "linux-arm64-musl",
      "linux-x64",
      "linux-x64-baseline",
      "linux-x64-musl",
      "linux-x64-musl-baseline",
      "macos-arm64",
    ]);
  });

  test.each(Object.keys(recorded.missingRows))(
    "T3 a lock missing the %s row that mise lock --check reports gives one toolchain finding naming that row",
    async (platform) => {
      const lock = miseLockWithoutPlatform(realLock, platform);
      expect(lock).not.toBe(realLock);
      const dir = fixtureFolder({ "mise.toml": realToml, "mise.lock": lock });
      const env = isolatedMiseEnv(dir);
      const fakeFindings = await checkToolchain({
        root: dir,
        env,
        mise: fakeMiseAdapter({
          checkLock: {
            kind: "ok",
            entries: recorded.missingRows[platform] ?? [],
          },
        }),
        includeWorkflows: false,
        includeSupportFloor: false,
      });
      expect(
        fakeFindings.map((finding) => ({
          id: finding.id,
          names: finding.detail.includes(
            `mise.lock is missing platform ${platform} for bun@${readRealToolchainPin()}.`,
          ),
        })),
      ).toEqual([{ id: "D9", names: true }]);

      await runWithMiseVersionGate(
        {
          mise: realMise,
          cwd: dir,
          env,
          ciEnv: process.env,
          recordedVersionOutput: recorded.versionOutput,
        },
        async () => {
          const realCheck = realMise.checkLock({ cwd: dir, env });
          expect(realCheck.kind).toBe("ok");
          if (realCheck.kind !== "ok") return;
          expect(summarizeEntries(realCheck.entries)).toEqual(
            summarizeEntries(recorded.missingRows[platform] ?? []),
          );
          expect(
            await checkToolchain({
              root: dir,
              env,
              mise: realMise,
              includeWorkflows: false,
              includeSupportFloor: false,
            }),
          ).toEqual(fakeFindings);
        },
      );
    },
  );

  test("bun run record:mise-contract re-records mise-contract-fixture.json with isolated MISE_* folders", async () => {
    const manifest: unknown = JSON.parse(
      readFileSync(join(import.meta.dir, "../../../../package.json"), "utf8"),
    );
    const scripts: unknown =
      typeof manifest === "object" && manifest !== null
        ? Reflect.get(manifest, "scripts")
        : undefined;
    const command: unknown =
      typeof scripts === "object" && scripts !== null
        ? Reflect.get(scripts, "record:mise-contract")
        : undefined;
    expect(typeof command).toBe("string");
    expect(String(command)).toContain("record-mise-contract.ts");

    const dir = fixtureFolder({});
    await runWithMiseVersionGate(
      {
        mise: realMise,
        cwd: dir,
        env: isolatedMiseEnv(dir),
        ciEnv: process.env,
        recordedVersionOutput: recorded.versionOutput,
      },
      () => {
        const outPath = join(dir, "recorded.json");
        const freshlyRecorded = recordMiseContract(outPath);
        expect(freshlyRecorded.locks).toEqual(recorded.locks);
        expect(freshlyRecorded.missingRows).toEqual(recorded.missingRows);
        const { missingRows, ...contract } = freshlyRecorded;
        expect(JSON.parse(readFileSync(outPath, "utf8"))).toEqual(contract);
        expect(
          JSON.parse(
            readFileSync(join(dir, "mise-contract-missing-rows.json"), "utf8"),
          ),
        ).toEqual(missingRows);
      },
    );
  });
});
