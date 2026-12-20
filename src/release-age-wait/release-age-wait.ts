import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProgramRun } from "../shared/programs.ts";
import {
  collectLockedVersions,
  collectMiseBunVersion,
  collectPinnedVersions,
  diffNewVersions,
  judgeReleaseAgeWait,
  type NewPackageVersion,
  type PackageVersionEntry,
  parseBunfigReleaseAgeWait,
  type ReleaseAgeWait,
} from "./rules.ts";
import { lookupPackageTimes, type PackageTimesResult } from "./seam.ts";
import {
  KERNEL_LOCKFILE,
  WORKSPACE_KERNEL_LOCKFILE,
} from "../shared/recipe.ts";

const monitoredFiles = [
  { path: "package.json", kind: "manifest" },
  { path: "generated-repository/settings/package.json", kind: "manifest" },
  { path: "bun.lock", kind: "lockfile" },
  { path: KERNEL_LOCKFILE, kind: "lockfile" },
  { path: WORKSPACE_KERNEL_LOCKFILE, kind: "lockfile" },
  { path: "mise.toml", kind: "mise" },
] as const;

type MonitoredFile = (typeof monitoredFiles)[number];

export type Violation = {
  readonly name: string;
  readonly version: string;
  readonly sources: readonly string[];
  readonly publishedAt: string;
  readonly allowedAt: string;
};

type FileEntriesResult =
  | { readonly ok: true; readonly versions: readonly PackageVersionEntry[] }
  | {
      readonly ok: false;
      readonly cause:
        | "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED"
        | "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE";
      readonly detail: string;
      readonly repair?: string;
    };

export type GateCheckOutcome =
  | {
      readonly kind: "ok";
      readonly message: string;
      readonly waitSeconds: number;
      readonly checkedCount: number;
    }
  | {
      readonly kind: "unmet";
      readonly message: string;
      readonly waitSeconds: number;
      readonly checkedCount: number;
      readonly violations: readonly Violation[];
    }
  | {
      readonly kind: "registry-failed";
      readonly message: string;
      readonly errors: readonly string[];
    }
  | {
      readonly kind: "publish-time-missing";
      readonly message: string;
      readonly missing: readonly string[];
    }
  | {
      readonly kind: "refused";
      readonly cause:
        | "DOMAIN_RELEASE_AGE_WAIT_CONFIG_UNREADABLE"
        | "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE"
        | "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED";
      readonly message: string;
    };

export const configRepair =
  'set minimumReleaseAge under [install] in bunfig.toml (for example "3d", "72h" or 259200), then run release-age-wait gate again.';
const nowEnvRepair =
  "set RELEASE_AGE_WAIT_NOW to an ISO-8601 timestamp or epoch milliseconds, or unset it, then run release-age-wait gate again.";
export const packageRepair =
  "fix the invalid JSON, JSONC, or TOML syntax in the named dependency or toolchain file, then run release-age-wait gate again.";
export const registryRepair =
  "check network access to https://registry.npmjs.org (or fix the recorded publish-times file), then run release-age-wait gate again.";
export const missingTimeRepair =
  "confirm the package and version exist on https://registry.npmjs.org with a valid time entry, or pin the previous version, then run release-age-wait gate again.";
const notRepositoryRepair =
  "pass --root a git checkout (this folder is not a repository git can open), then run release-age-wait gate again.";
const fetchRepair = (base: string) =>
  `run git fetch for ${base} (unshallow a shallow clone), then run release-age-wait gate again.`;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseMonitoredFile(
  kind: "manifest" | "lockfile" | "mise",
  text: string,
  source: string,
) {
  switch (kind) {
    case "manifest":
      return collectPinnedVersions(text, source);
    case "lockfile":
      return collectLockedVersions(text, source);
    case "mise":
      return collectMiseBunVersion(text, source);
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

async function readMonitoredAtBase(
  git: (args: readonly string[]) => Promise<ProgramRun>,
  since: string,
  base: string,
  file: MonitoredFile,
): Promise<FileEntriesResult> {
  const existsAtBase = await git(["cat-file", "-e", `${since}:${file.path}`]);
  if (!existsAtBase.ok) return { ok: true, versions: [] };
  const shown = await git(["show", `${since}:${file.path}`]);
  if (!shown.ok)
    return {
      ok: false,
      cause: "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED",
      detail: shown.detail,
    };
  const parsed = parseMonitoredFile(
    file.kind,
    shown.stdout,
    `${base}:${file.path}`,
  );
  if (!parsed.ok)
    return {
      ok: false,
      cause: "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE",
      detail: parsed.detail,
    };
  return { ok: true, versions: parsed.versions };
}

function readMonitoredOnDisk(
  root: string,
  file: MonitoredFile,
): FileEntriesResult {
  const diskPath = join(root, file.path);
  if (!existsSync(diskPath)) return { ok: true, versions: [] };
  let diskText: string;
  try {
    diskText = readFileSync(diskPath, "utf8");
  } catch (error) {
    return {
      ok: false,
      cause: "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE",
      detail: `${file.path} could not be read: ${describe(error)}`,
    };
  }
  const parsed = parseMonitoredFile(file.kind, diskText, file.path);
  if (!parsed.ok)
    return {
      ok: false,
      cause: "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE",
      detail: parsed.detail,
    };
  return { ok: true, versions: parsed.versions };
}

async function collectChanges(
  git: (args: readonly string[]) => Promise<ProgramRun>,
  root: string,
  base: string,
): Promise<
  | { readonly ok: true; readonly added: readonly NewPackageVersion[] }
  | {
      readonly ok: false;
      readonly cause:
        | "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED"
        | "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE";
      readonly detail: string;
      readonly repair?: string;
    }
> {
  const inside = await git(["rev-parse", "--show-toplevel"]);
  if (!inside.ok)
    return {
      ok: false,
      cause: "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED",
      detail: inside.detail,
      repair: inside.repair ?? notRepositoryRepair,
    };
  const mergeBase = await git(["merge-base", base, "HEAD"]);
  if (!mergeBase.ok)
    return {
      ok: false,
      cause: "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED",
      detail: mergeBase.detail,
      ...(mergeBase.repair === undefined ? {} : { repair: mergeBase.repair }),
    };
  const since = mergeBase.stdout.trim();
  const addedPerFile: PackageVersionEntry[] = [];

  for (const file of monitoredFiles) {
    const baseResult = await readMonitoredAtBase(git, since, base, file);
    if (!baseResult.ok) return baseResult;

    const diskResult = readMonitoredOnDisk(root, file);
    if (!diskResult.ok) return diskResult;

    for (const added of diffNewVersions(
      baseResult.versions,
      diskResult.versions,
    )) {
      addedPerFile.push({
        name: added.name,
        version: added.version,
        source: file.path,
      });
    }
  }

  return { ok: true, added: diffNewVersions([], addedPerFile) };
}

function readBunfigWait(
  root: string,
):
  | { readonly ok: true; readonly wait: ReleaseAgeWait }
  | { readonly ok: false; readonly detail: string } {
  const bunfigPath = join(root, "bunfig.toml");
  if (!existsSync(bunfigPath))
    return { ok: false, detail: "bunfig.toml is missing from the repository." };
  try {
    return parseBunfigReleaseAgeWait(readFileSync(bunfigPath, "utf8"));
  } catch (error) {
    return {
      ok: false,
      detail: `bunfig.toml could not be read: ${describe(error)}`,
    };
  }
}

function parseNowMs(
  environment: Readonly<Record<string, string | undefined>>,
):
  | { readonly ok: true; readonly nowMs: number }
  | { readonly ok: false; readonly detail: string } {
  const raw = environment.RELEASE_AGE_WAIT_NOW;
  if (raw === undefined || raw.trim() === "")
    return { ok: true, nowMs: Date.now() };
  const trimmed = raw.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed);
  if (!Number.isFinite(parsed))
    return {
      ok: false,
      detail: `RELEASE_AGE_WAIT_NOW ${JSON.stringify(raw)} is not a valid timestamp.`,
    };
  return { ok: true, nowMs: parsed };
}

type VersionCheck =
  | { readonly kind: "ok" }
  | { readonly kind: "registry-error"; readonly detail: string }
  | { readonly kind: "missing-time"; readonly detail: string }
  | { readonly kind: "violation"; readonly violation: Violation };

function evaluateOneVersion(
  item: NewPackageVersion,
  entry: PackageTimesResult | undefined,
  nowMs: number,
  wait: ReleaseAgeWait,
): VersionCheck {
  if (entry === undefined || !entry.ok)
    return {
      kind: "registry-error",
      detail: entry?.detail ?? `no registry response for ${item.name}`,
    };
  const publishedAt = Object.hasOwn(entry.times, item.version)
    ? entry.times[item.version]
    : undefined;
  if (publishedAt === undefined)
    return { kind: "missing-time", detail: `${item.name}@${item.version}` };
  const judged = judgeReleaseAgeWait(publishedAt, nowMs, wait);
  if (!judged.ok)
    return {
      kind: "missing-time",
      detail: `${item.name}@${item.version} (${judged.detail})`,
    };
  if (judged.allowed) return { kind: "ok" };
  return {
    kind: "violation",
    violation: {
      name: item.name,
      version: item.version,
      sources: item.sources,
      publishedAt: judged.publishedAt,
      allowedAt: judged.allowedAt,
    },
  };
}

function formatViolationsMessage(
  wait: ReleaseAgeWait,
  violations: readonly Violation[],
): string {
  const lines = violations.map(
    (violation) =>
      `${violation.name}@${violation.version} (${violation.sources.join(", ")}) published ${violation.publishedAt}, allowed at ${violation.allowedAt}`,
  );
  const latestAllowedAt =
    violations
      .map((violation) => violation.allowedAt)
      .sort(compareText)
      .at(-1) ?? "";
  return `Release-age wait (${wait.raw}) unmet for ${String(violations.length)} package version(s): ${lines.join("; ")}. Repair: wait until ${latestAllowedAt}, or pin the previous version, then run release-age-wait gate again.`;
}

function summarizeResults(
  base: string,
  wait: ReleaseAgeWait,
  checkedCount: number,
  checks: readonly VersionCheck[],
): GateCheckOutcome {
  const registryErrors: string[] = [];
  const missingTimes: string[] = [];
  const violations: Violation[] = [];
  for (const check of checks) {
    if (check.kind === "registry-error") registryErrors.push(check.detail);
    else if (check.kind === "missing-time") missingTimes.push(check.detail);
    else if (check.kind === "violation") violations.push(check.violation);
  }
  if (registryErrors.length > 0) {
    const errors = [...new Set(registryErrors)];
    return {
      kind: "registry-failed",
      message: `Registry lookup failed: ${errors.join("; ")}. Repair: ${registryRepair}`,
      errors,
    };
  }
  if (missingTimes.length > 0)
    return {
      kind: "publish-time-missing",
      message: `Missing npm publish time for ${missingTimes.join(", ")}. Repair: ${missingTimeRepair}`,
      missing: missingTimes,
    };
  if (violations.length > 0)
    return {
      kind: "unmet",
      message: formatViolationsMessage(wait, violations),
      waitSeconds: wait.seconds,
      checkedCount,
      violations,
    };
  return {
    kind: "ok",
    message: `All ${String(checkedCount)} new package version(s) since ${base} meet the ${wait.raw} release-age wait.`,
    waitSeconds: wait.seconds,
    checkedCount,
  };
}

export async function runReleaseAgeWaitCheck(options: {
  readonly git: (args: readonly string[]) => Promise<ProgramRun>;
  readonly root: string;
  readonly base: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
}): Promise<GateCheckOutcome> {
  const config = readBunfigWait(options.root);
  if (!config.ok)
    return {
      kind: "refused",
      cause: "DOMAIN_RELEASE_AGE_WAIT_CONFIG_UNREADABLE",
      message: `${config.detail} Repair: ${configRepair}`,
    };
  const now = parseNowMs(options.environment);
  if (!now.ok)
    return {
      kind: "refused",
      cause: "DOMAIN_RELEASE_AGE_WAIT_CONFIG_UNREADABLE",
      message: `${now.detail} Repair: ${nowEnvRepair}`,
    };
  const changes = await collectChanges(options.git, options.root, options.base);
  if (!changes.ok) {
    const repair =
      changes.cause === "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE"
        ? packageRepair
        : (changes.repair ?? fetchRepair(options.base));
    return {
      kind: "refused",
      cause: changes.cause,
      message: `${changes.detail}. Repair: ${repair}`,
    };
  }
  if (changes.added.length === 0)
    return {
      kind: "ok",
      message: `No new pinned or locked package versions since ${options.base}.`,
      waitSeconds: config.wait.seconds,
      checkedCount: 0,
    };
  const uniqueNames = [
    ...new Set(changes.added.map((entry) => entry.name)),
  ].sort(compareText);
  const lookedUp = await lookupPackageTimes(uniqueNames, options.environment);
  const checks = changes.added.map((item) =>
    evaluateOneVersion(item, lookedUp.get(item.name), now.nowMs, config.wait),
  );
  return summarizeResults(
    options.base,
    config.wait,
    changes.added.length,
    checks,
  );
}
