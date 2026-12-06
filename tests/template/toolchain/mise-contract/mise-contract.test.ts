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
  LOCK_CHECK_DIAG_ARGS,
  logMiseProbeDiagnostics,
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

  test("isolatedMiseEnv builds from the given base only and drops inherited MISE_* variables", () => {
    const dir = fixtureFolder({});
    const previousInstalls = process.env.MISE_INSTALLS_DIR;
    const previousGlobalConfig = process.env.MISE_GLOBAL_CONFIG_FILE;
    process.env.MISE_INSTALLS_DIR = "/host/mise/installs";
    process.env.MISE_GLOBAL_CONFIG_FILE = "/host/mise/config.toml";
    try {
      const fromParent = isolatedMiseEnv(dir);
      expect(fromParent.MISE_INSTALLS_DIR).toBeUndefined();
      expect(fromParent.MISE_GLOBAL_CONFIG_FILE).toBeUndefined();

      const binPath = join(dir, "bin");
      const fromBase = isolatedMiseEnv(dir, {
        PATH: binPath,
        MISE_INSTALLS_DIR: join(dir, "base-installs"),
        MISE_GLOBAL_CONFIG_FILE: join(dir, "base-config.toml"),
        MISE_ENV: "production",
      });
      expect(fromBase.PATH).toBe(binPath);
      expect(fromBase.MISE_INSTALLS_DIR).toBeUndefined();
      expect(fromBase.MISE_GLOBAL_CONFIG_FILE).toBeUndefined();
      expect(fromBase.MISE_ENV).toBeUndefined();
      expect(Object.keys(fromBase).sort()).toEqual([
        "MISE_CACHE_DIR",
        "MISE_CONFIG_DIR",
        "MISE_DATA_DIR",
        "MISE_STATE_DIR",
        "PATH",
      ]);
    } finally {
      if (previousInstalls === undefined) delete process.env.MISE_INSTALLS_DIR;
      else process.env.MISE_INSTALLS_DIR = previousInstalls;
      if (previousGlobalConfig === undefined)
        delete process.env.MISE_GLOBAL_CONFIG_FILE;
      else process.env.MISE_GLOBAL_CONFIG_FILE = previousGlobalConfig;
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
      "missing checksum fails with D9",
      "missingChecksum",
      realToml,
      miseLockWithoutChecksums(realLock),
      ["D9", "D9", "D9"],
    ],
  ];

  test.each(cases)(
    "%s: real mise matches recorded output and both adapters produce identical findings",
    async (_label, key, toml, lock, expectedIds) => {
      const dir = fixtureFolder({ "mise.toml": toml, "mise.lock": lock });
      const env = isolatedMiseEnv(dir);
      const probeEnv = { ...env };
      delete probeEnv.CI;
      const fakeMise: MiseAdapter = fakeMiseAdapter({
        checkLock: { kind: "ok", entries: recorded.locks[key] },
      });
      const fakeFindings = await checkToolchain({
        root: dir,
        env: probeEnv,
        mise: fakeMise,
        includeWorkflows: false,
      });
      expect<readonly string[]>(
        fakeFindings.map((finding) => finding.id),
      ).toEqual(expectedIds);

      await runWithMiseVersionGate(
        {
          mise: realMise,
          cwd: dir,
          env,
          recordedVersionOutput: recorded.versionOutput,
        },
        async () => {
          const realCheck = realMise.checkLock({ cwd: dir, env: probeEnv });
          const matchesRecorded =
            realCheck.kind === "ok" &&
            JSON.stringify(summarizeEntries(realCheck.entries)) ===
              JSON.stringify(summarizeEntries(recorded.locks[key]));
          if (key === "good" && !matchesRecorded)
            logMiseProbeDiagnostics(
              "mise-contract-good-lock",
              LOCK_CHECK_DIAG_ARGS,
              dir,
              probeEnv,
            );
          expect(realCheck.kind).toBe("ok");
          expect(realCheck.kind).toBe("ok");
          if (realCheck.kind !== "ok") return;
          expect(summarizeEntries(realCheck.entries)).toEqual(
            summarizeEntries(recorded.locks[key]),
          );
          const realFindings = await checkToolchain({
            root: dir,
            env: probeEnv,
            mise: realMise,
            includeWorkflows: false,
          });
          expect(fakeFindings).toEqual(realFindings);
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
        recordedVersionOutput: recorded.versionOutput,
      },
      () => {
        const outPath = join(dir, "recorded.json");
        const freshlyRecorded = recordMiseContract(outPath);
        expect(freshlyRecorded.locks).toEqual(recorded.locks);
        expect(JSON.parse(readFileSync(outPath, "utf8"))).toEqual(
          freshlyRecorded,
        );
      },
    );
  });
});
