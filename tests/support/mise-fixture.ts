import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import {
  type BunVersion,
  readToolchain,
} from "../../scripts/check-toolchain.ts";
import {
  type BunVersionProbeResult,
  isMiseVersion,
  LOCK_PLATFORMS,
  type LockCheckEntry,
  type MiseAdapter,
  type MiseInstallResult,
  type MiseLockCheckResult,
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
  };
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

export function isolatedMiseEnv(
  root: string,
  base: ProcessEnvironment = process.env,
): Record<string, string | undefined> {
  const cleaned: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(base))
    if (!key.startsWith("MISE_")) cleaned[key] = value;
  return {
    ...cleaned,
    MISE_DATA_DIR: join(root, ".mise-data"),
    MISE_STATE_DIR: join(root, ".mise-state"),
    MISE_CACHE_DIR: join(root, ".mise-cache"),
    MISE_CONFIG_DIR: join(root, ".mise-config"),
  };
}

export type FakeMiseOverrides = {
  readonly version?: MiseVersionResult;
  readonly checkLock?: MiseLockCheckResult;
  readonly whichBun?: MisePathResult;
  readonly installLocked?:
    | MiseInstallResult
    | (() => Promise<MiseInstallResult>);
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
    whichBun: () => overrides.whichBun ?? { kind: "ok", path: "/fake/bun" },
    installLocked: async () => {
      if (typeof overrides.installLocked === "function")
        return await overrides.installLocked();
      return overrides.installLocked ?? { kind: "ok" };
    },
    bunVersionAt: () =>
      overrides.bunVersionAt ?? { kind: "ok", version: readRealToolchainPin() },
  };
}

const DIAG_MAX_CHARS = 4_000;
const DIAG_TIMEOUT_MS = 10_000;

export const LOCK_CHECK_DIAG_ARGS = [
  "mise",
  "lock",
  "--check",
  "--json",
  "bun",
  "--platform",
  LOCK_PLATFORMS.join(","),
] as const;

function runDiagCommand(
  argv: readonly string[],
  cwd: string,
  env: ProcessEnvironment,
): {
  readonly exitCode: string;
  readonly signal: string;
  readonly stdout: string;
  readonly stderr: string;
} {
  try {
    const child = Bun.spawnSync([...argv], {
      cwd,
      env: { ...env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: DIAG_TIMEOUT_MS,
      killSignal: "SIGKILL",
    });
    return {
      exitCode: String(child.exitCode),
      signal: String(child.signalCode ?? "null"),
      stdout: new TextDecoder("utf-8")
        .decode(child.stdout ?? new Uint8Array())
        .slice(0, DIAG_MAX_CHARS),
      stderr: new TextDecoder("utf-8")
        .decode(child.stderr ?? new Uint8Array())
        .slice(0, DIAG_MAX_CHARS),
    };
  } catch (error) {
    return {
      exitCode: "spawn-error",
      signal: "null",
      stdout: "",
      stderr: String(error).slice(0, DIAG_MAX_CHARS),
    };
  }
}

function sortedDefinedKeys(env: ProcessEnvironment): string {
  return Object.keys(env)
    .filter((key) => env[key] !== undefined)
    .sort()
    .join(", ");
}

function pathEntryLines(
  label: string,
  pathValue: string | undefined,
): string[] {
  const entries =
    pathValue === undefined || pathValue === ""
      ? ["(empty)"]
      : pathValue.split(delimiter);
  return [`${label}:`, ...entries.map((entry) => `  ${entry}`)];
}

export function logMiseProbeDiagnostics(
  label: string,
  argv: readonly string[],
  cwd: string,
  env: ProcessEnvironment,
): void {
  const resolved = Bun.which("mise", { PATH: env.PATH ?? "" });
  const version = runDiagCommand(["mise", "--version"], cwd, env);
  const probe = runDiagCommand(argv, cwd, env);
  const rawLines = [
    `=== ${label} ===`,
    `command: ${argv.join(" ")}`,
    `resolved-mise: ${resolved ?? "(null)"}`,
    `mise-version-exit: ${version.exitCode} signal: ${version.signal}`,
    `mise-version-stdout: ${version.stdout.trim()}`,
    `mise-version-stderr: ${version.stderr.trim()}`,
    `platform: ${process.platform} arch: ${process.arch}`,
    `passed-env-keys: ${sortedDefinedKeys(env)}`,
    `process-env-keys: ${sortedDefinedKeys(process.env)}`,
    ...pathEntryLines("passed-PATH", env.PATH),
    ...pathEntryLines("process-PATH", process.env.PATH),
    `probe-exit-code: ${probe.exitCode}`,
    `probe-signal: ${probe.signal}`,
    "probe-stdout-begin:",
    probe.stdout,
    "probe-stdout-end",
    "probe-stderr-begin:",
    probe.stderr,
    "probe-stderr-end",
  ];
  const prefixed = rawLines
    .join("\n")
    .split(/\r?\n/)
    .map((line) => `MISE-DIAG ${line}`)
    .join("\n");
  process.stderr.write(`${prefixed}\n`);
}

export function logMiseTrustDiagnostics(
  cwd: string,
  env: ProcessEnvironment,
): void {
  logMiseProbeDiagnostics(
    "setup-mise-trust-control",
    ["mise", "which", "bun"],
    cwd,
    env,
  );
}
