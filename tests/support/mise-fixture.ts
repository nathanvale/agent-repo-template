import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type BunVersion,
  readToolchain,
} from "../../scripts/check-toolchain.ts";
import {
  type BunVersionProbeResult,
  isMiseVersion,
  type LockCheckEntry,
  type MiseAdapter,
  type MiseInstallResult,
  type MiseLockCheckResult,
  type MiseLockResult,
  type MisePathResult,
  type MiseVersion,
  type MiseVersionResult,
  parseLockCheckJson,
  parseMiseVersionOutput,
  type ProcessEnvironment,
} from "../../scripts/mise-adapter.ts";

const REPOSITORY_ROOT = join(import.meta.dir, "../..");

export type MiseContractRecording = {
  readonly versionOutput: string;
  readonly locks: {
    readonly good: readonly LockCheckEntry[];
    readonly mismatched: readonly LockCheckEntry[];
    readonly missingPlatform: readonly LockCheckEntry[];
    readonly missingChecksum: readonly LockCheckEntry[];
  };
  readonly missingRows: Readonly<Record<string, readonly LockCheckEntry[]>>;
};

export function readRealMiseToml(): string {
  return readFileSync(join(REPOSITORY_ROOT, "mise.toml"), "utf8");
}

export function readRealMiseLock(): string {
  return readFileSync(join(REPOSITORY_ROOT, "mise.lock"), "utf8");
}

export function readRealToolchainPin(): BunVersion {
  const config = readToolchain({ miseToml: readRealMiseToml() });
  if (!config.ok)
    throw new Error(`Real mise.toml is invalid: ${config.problem.cause}`);
  return config.pin;
}

export function mismatchedBunVersion(pin: BunVersion): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(pin);
  if (match === null) return "0.0.1";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  return `${String(major)}.${String(minor)}.${String(patch > 0 ? patch - 1 : patch + 1)}`;
}

export function loadMiseContractRecording(): MiseContractRecording {
  const path = join(
    REPOSITORY_ROOT,
    "tests/template/toolchain/mise-contract/mise-contract-fixture.json",
  );
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof raw !== "object" || raw === null)
    throw new Error("mise-contract-fixture.json must be an object");
  const versionOutput: unknown = Reflect.get(raw, "versionOutput");
  const locks: unknown = Reflect.get(raw, "locks");
  if (
    typeof versionOutput !== "string" ||
    typeof locks !== "object" ||
    locks === null
  )
    throw new Error("mise-contract-fixture.json is malformed");
  const readList = (key: string): readonly LockCheckEntry[] => {
    const value: unknown = Reflect.get(locks, key);
    const parsed = parseLockCheckJson(JSON.stringify(value));
    if (parsed === undefined)
      throw new Error(`mise-contract-fixture.json missing locks.${key}`);
    return parsed;
  };
  return {
    versionOutput,
    locks: {
      good: readList("good"),
      mismatched: readList("mismatched"),
      missingPlatform: readList("missingPlatform"),
      missingChecksum: readList("missingChecksum"),
    },
    missingRows: readMissingRows(
      JSON.parse(
        readFileSync(
          join(
            REPOSITORY_ROOT,
            "tests/template/toolchain/mise-contract/mise-contract-missing-rows.json",
          ),
          "utf8",
        ),
      ),
    ),
  };
}

function readMissingRows(
  value: unknown,
): Readonly<Record<string, readonly LockCheckEntry[]>> {
  if (typeof value !== "object" || value === null)
    throw new Error(
      "mise-contract-missing-rows.json is not an object. Repair: run bun run record:mise-contract.",
    );
  return Object.fromEntries(
    Object.entries(value).map(([platform, entries]) => {
      const parsed = parseLockCheckJson(JSON.stringify(entries));
      if (parsed === undefined)
        throw new Error(
          `mise-contract-missing-rows.json ${platform} is not a mise lock --check list. Repair: run bun run record:mise-contract.`,
        );
      return [platform, parsed];
    }),
  );
}

export function miseVersionLiteral(version: string): MiseVersion {
  if (!isMiseVersion(version))
    throw new Error(`Invalid mise version literal: ${version}`);
  return version;
}

export function miseLockWithoutPlatform(
  lockText: string,
  platform: string,
): string {
  const escaped = platform.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `\\[tools\\.bun\\."platforms\\.${escaped}"\\][\\s\\S]*?(?=\\n\\[|$)`,
  );
  return lockText.replace(pattern, "");
}

export function miseLockWithoutChecksums(lockText: string): string {
  return lockText.replace(/^checksum = .*\n/gm, "");
}

export function miseTomlWithBun(tomlText: string, version: string): string {
  return tomlText.replace(/bun = "[^"]+"/, `bun = "${version}"`);
}

export function writeFixtureFiles(
  root: string,
  files: Readonly<Record<string, string>>,
): void {
  Object.entries(files).forEach(([relativePath, content]) => {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  });
}

const ALLOWED_MISE_ENV_KEYS = [
  "PATH",
  "HOME",
  "LANG",
  "TMPDIR",
  "USER",
  "SHELL",
] as const;

export function isolatedMiseEnv(
  root: string,
  base: ProcessEnvironment = process.env,
  extra: ProcessEnvironment = {},
): Record<string, string | undefined> {
  const cleaned: Record<string, string | undefined> = {};
  for (const key of ALLOWED_MISE_ENV_KEYS) {
    const value = base[key];
    if (value !== undefined) cleaned[key] = value;
  }
  const overrides: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) overrides[key] = value;
  }
  return {
    ...cleaned,
    MISE_DATA_DIR: join(root, ".mise-data"),
    MISE_STATE_DIR: join(root, ".mise-state"),
    MISE_CACHE_DIR: join(root, ".mise-cache"),
    MISE_CONFIG_DIR: join(root, ".mise-config"),
    ...overrides,
  };
}

export type FakeMiseOverrides = {
  readonly version?: MiseVersionResult;
  readonly checkLock?: MiseLockCheckResult;
  readonly whichBun?: MisePathResult;
  readonly installLocked?:
    | MiseInstallResult
    | (() => Promise<MiseInstallResult>);
  readonly lockBun?: MiseLockResult | (() => Promise<MiseLockResult>);
  readonly bunVersionAt?: BunVersionProbeResult;
};

export function fakeMiseAdapter(
  overrides: FakeMiseOverrides = {},
): MiseAdapter {
  const recording = loadMiseContractRecording();
  const parsedVersion = parseMiseVersionOutput(recording.versionOutput);
  const defaultVersion: MiseVersionResult = parsedVersion.ok
    ? { kind: "ok", version: parsedVersion.version }
    : { kind: "invalid-version", firstLine: parsedVersion.firstLine };
  return {
    version: () => overrides.version ?? defaultVersion,
    checkLock: () =>
      overrides.checkLock ?? { kind: "ok", entries: recording.locks.good },
    whichBun: () =>
      overrides.whichBun ?? { kind: "ok", path: process.execPath },
    installLocked: async () => {
      if (typeof overrides.installLocked === "function")
        return await overrides.installLocked();
      return overrides.installLocked ?? { kind: "ok" };
    },
    lockBun: async () => {
      if (typeof overrides.lockBun === "function")
        return await overrides.lockBun();
      return overrides.lockBun ?? { kind: "ok" };
    },
    bunVersionAt: () =>
      overrides.bunVersionAt ?? { kind: "ok", version: readRealToolchainPin() },
  };
}
