import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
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
  miseTomlWithBun,
  readRealMiseLock,
  readRealMiseToml,
  writeFixtureFiles,
} from "../../../support/mise-fixture.ts";
import { testFolder } from "../../../support/test-folder.ts";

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

  test("real mise is installed and reports a parseable version matching the contract", () => {
    const dir = fixtureFolder({ "mise.toml": realToml, "mise.lock": realLock });
    const result = realMise.version({
      cwd: dir,
      env: isolatedMiseEnv(dir),
    });
    expect(result.kind).toBe("ok");
    const recordedVersion = parseMiseVersionOutput(recorded.versionOutput);
    expect(recordedVersion.ok).toBe(true);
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
      miseTomlWithBun(realToml, "1.4.4"),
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
      const realCheck = realMise.checkLock({ cwd: dir, env });
      expect(realCheck.kind).toBe("ok");
      if (realCheck.kind !== "ok") return;
      expect(summarizeEntries(realCheck.entries)).toEqual(
        summarizeEntries(recorded.locks[key]),
      );

      const fakeMise: MiseAdapter = fakeMiseAdapter({
        checkLock: { kind: "ok", entries: recorded.locks[key] },
      });
      const realFindings = await checkToolchain({
        root: dir,
        env,
        mise: realMise,
        includeWorkflows: false,
      });
      const fakeFindings = await checkToolchain({
        root: dir,
        env,
        mise: fakeMise,
        includeWorkflows: false,
      });
      expect<readonly string[]>(
        realFindings.map((finding) => finding.id),
      ).toEqual(expectedIds);
      expect(fakeFindings).toEqual(realFindings);
    },
  );
});
