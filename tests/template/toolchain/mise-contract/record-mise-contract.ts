import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

function captureVersionOutput(scratchRoot: string): string {
  const child = Bun.spawnSync(["mise", "--version"], {
    cwd: scratchRoot,
    env: isolatedMiseEnv(scratchRoot),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
    killSignal: "SIGKILL",
  });
  if (child.exitCode !== 0)
    throw new Error(
      `mise --version exited ${String(child.exitCode)}. Repair: install mise on PATH and run bun run record:mise-contract.`,
    );
  const firstLine = new TextDecoder("utf-8")
    .decode(child.stdout)
    .split(/\r?\n/)[0]
    ?.trim();
  if (firstLine === undefined || firstLine.length === 0)
    throw new Error("mise --version produced empty output.");
  return firstLine;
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
    const recording: MiseContractRecording = {
      versionOutput: captureVersionOutput(scratchRoot),
      locks: {
        good: captureLockCase(mise, scratchRoot, "good", realToml, realLock),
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
    };
    writeFileSync(
      outputPath,
      `${JSON.stringify(recording, null, 2)}\n`,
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
