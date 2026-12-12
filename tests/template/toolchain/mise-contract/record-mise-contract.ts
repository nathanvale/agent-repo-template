import { rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  createMiseAdapter,
  type LockCheckEntry,
  type MiseAdapter,
} from "../../../../scripts/mise-adapter.ts";
import {
  isolatedMiseEnv,
  type MiseContractRecording,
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

const MISSING_ROWS_FILE = "mise-contract-missing-rows.json";
const DEFAULT_FIXTURE_PATH = join(
  import.meta.dir,
  "mise-contract-fixture.json",
);

function captureLockCase(
  mise: MiseAdapter,
  scratchRoot: string,
  name: string,
  toml: string,
  lock: string,
): readonly LockCheckEntry[] {
  const dir = join(scratchRoot, name);
  writeFixtureFiles(dir, { "mise.toml": toml, "mise.lock": lock });
  const result = mise.checkLock({ cwd: dir, env: isolatedMiseEnv(dir) });
  if (result.kind !== "ok")
    throw new Error(
      `mise lock --check failed for case "${name}" (${result.kind}). Repair: install mise matching mise.toml min_version and run bun run record:mise-contract.`,
    );
  return result.entries;
}

function captureVersionOutput(mise: MiseAdapter, scratchRoot: string): string {
  const result = mise.version({
    cwd: scratchRoot,
    env: isolatedMiseEnv(scratchRoot),
  });
  if (result.kind !== "ok")
    throw new Error(
      `mise --version failed (${result.kind}). Repair: install mise on PATH and run bun run record:mise-contract.`,
    );
  return result.version;
}

export function recordMiseContract(
  outputPath: string = DEFAULT_FIXTURE_PATH,
): MiseContractRecording {
  const scratchRoot = testFolder("mise-contract-record-");
  try {
    const realToml = readRealMiseToml();
    const realLock = readRealMiseLock();
    const mismatched = mismatchedBunVersion(readRealToolchainPin());
    const mise = createMiseAdapter();
    const good = captureLockCase(mise, scratchRoot, "good", realToml, realLock);
    const rows = [
      ...new Set(
        good.flatMap((entry) =>
          entry.tool === "bun" && entry.platform !== null
            ? [entry.platform]
            : [],
        ),
      ),
    ];
    const recording: MiseContractRecording = {
      versionOutput: captureVersionOutput(mise, scratchRoot),
      locks: {
        good,
        mismatched: captureLockCase(
          mise,
          scratchRoot,
          "mismatched",
          miseTomlWithBun(realToml, mismatched),
          realLock,
        ),
        missingPlatform: captureLockCase(
          mise,
          scratchRoot,
          "missing-platform",
          realToml,
          miseLockWithoutPlatform(realLock, "macos-arm64"),
        ),
        missingChecksum: captureLockCase(
          mise,
          scratchRoot,
          "missing-checksum",
          realToml,
          miseLockWithoutChecksums(realLock),
        ),
      },
      missingRows: Object.fromEntries(
        rows.map((platform) => [
          platform,
          captureLockCase(
            mise,
            scratchRoot,
            `missing-row-${platform}`,
            realToml,
            miseLockWithoutPlatform(realLock, platform),
          ),
        ]),
      ),
    };
    const { missingRows, ...contract } = recording;
    writeFileSync(outputPath, `${JSON.stringify(contract, null, 2)}\n`, "utf8");
    writeFileSync(
      join(dirname(outputPath), MISSING_ROWS_FILE),
      `${JSON.stringify(missingRows, null, 2)}\n`,
      "utf8",
    );
    return recording;
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const target = Bun.argv[2] ?? DEFAULT_FIXTURE_PATH;
  recordMiseContract(target);
}
