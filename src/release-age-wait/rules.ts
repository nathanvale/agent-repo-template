import { EXACT_VERSION } from "../../scripts/toolchain-diagnostics.ts";

export type ReleaseAgeWait = {
  readonly kind: "release-age-wait";
  readonly raw: string;
  readonly seconds: number;
  readonly milliseconds: number;
};

export type PackageVersionEntry = {
  readonly name: string;
  readonly version: string;
  readonly source: string;
};

export type NewPackageVersion = {
  readonly name: string;
  readonly version: string;
  readonly sources: readonly string[];
};

export type ParseWaitResult =
  | { readonly ok: true; readonly wait: ReleaseAgeWait }
  | { readonly ok: false; readonly detail: string };

export type CollectResult =
  | { readonly ok: true; readonly versions: readonly PackageVersionEntry[] }
  | { readonly ok: false; readonly detail: string };

export type JudgeResult =
  | {
      readonly ok: true;
      readonly allowed: boolean;
      readonly publishedAt: string;
      readonly allowedAt: string;
    }
  | { readonly ok: false; readonly detail: string };

const DURATION_TEXT = /^(\d+)([smhdw])?$/;
const UNIT_SECONDS: Readonly<Record<string, number>> = {
  s: 1,
  m: 60,
  h: 3_600,
  d: 86_400,
  w: 604_800,
};
const DEPENDENCY_GROUPS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

function ownValue(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

function ownEntries(value: unknown): readonly (readonly [string, unknown])[] {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return [];
  return Object.entries(value);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function splitPackageAtVersion(spec: string): readonly [string, string] | null {
  const at = spec.lastIndexOf("@");
  if (at <= 0) return null;
  const name = spec.slice(0, at);
  const version = spec.slice(at + 1);
  if (name === "" || !EXACT_VERSION.test(version)) return null;
  return [name, version];
}

function overriddenPackageName(selector: string): string {
  const at = selector.indexOf("@", 1);
  return at < 0 ? selector : selector.slice(0, at);
}

function parseExactSpec(
  fallbackName: string,
  spec: string,
): readonly [string, string] | null {
  if (spec.startsWith("npm:")) return splitPackageAtVersion(spec.slice(4));
  if (EXACT_VERSION.test(spec)) return [fallbackName, spec];
  return null;
}

function makeWait(raw: string, seconds: number): ParseWaitResult {
  const milliseconds = seconds * 1_000;
  if (!Number.isSafeInteger(milliseconds) || seconds < 0)
    return {
      ok: false,
      detail: `minimumReleaseAge ${JSON.stringify(raw)} is outside the supported non-negative integer range.`,
    };
  return {
    ok: true,
    wait: {
      kind: "release-age-wait",
      raw,
      seconds,
      milliseconds,
    },
  };
}

function parseReleaseAgeWaitValue(value: unknown): ParseWaitResult {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0)
      return {
        ok: false,
        detail: `minimumReleaseAge must be a non-negative integer number of seconds, got ${String(value)}.`,
      };
    return makeWait(String(value), value);
  }
  if (typeof value === "string") {
    const matched = DURATION_TEXT.exec(value);
    if (matched === null)
      return {
        ok: false,
        detail: `minimumReleaseAge ${JSON.stringify(value)} is not a valid duration (expected Nd, Nh, Nm, Ns, Nw, or integer seconds).`,
      };
    const amount = Number(matched[1]);
    const unit = matched[2] ?? "s";
    const multiplier = UNIT_SECONDS[unit];
    if (multiplier === undefined)
      return {
        ok: false,
        detail: `minimumReleaseAge ${JSON.stringify(value)} uses an unsupported unit ${JSON.stringify(unit)}.`,
      };
    return makeWait(value, amount * multiplier);
  }
  return {
    ok: false,
    detail: `minimumReleaseAge must be a duration string or integer seconds, got ${typeof value}.`,
  };
}

export function parseBunfigReleaseAgeWait(tomlText: string): ParseWaitResult {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(tomlText);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `bunfig.toml is not valid TOML: ${detail}` };
  }
  const install = ownValue(parsed, "install");
  const camel = ownValue(install, "minimumReleaseAge");
  const kebab = ownValue(install, "minimum-release-age");
  if (camel !== undefined && kebab !== undefined)
    return {
      ok: false,
      detail:
        "bunfig.toml sets both minimumReleaseAge and minimum-release-age under [install].",
    };
  const chosen = camel !== undefined ? camel : kebab;
  if (chosen === undefined)
    return {
      ok: false,
      detail: "bunfig.toml does not set minimumReleaseAge under [install].",
    };
  return parseReleaseAgeWaitValue(chosen);
}

function collectEntriesFromRecord(
  record: unknown,
  source: string,
  nameOf: (key: string) => string,
  target: PackageVersionEntry[],
): void {
  for (const [key, spec] of ownEntries(record)) {
    if (typeof spec !== "string") continue;
    const resolved = parseExactSpec(nameOf(key), spec);
    if (resolved !== null)
      target.push({ name: resolved[0], version: resolved[1], source });
  }
}

export function collectPinnedVersions(
  jsonText: string,
  source: string,
): CollectResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `${source} is not valid JSON: ${detail}` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return { ok: false, detail: `${source} root value must be a JSON object.` };
  const found: PackageVersionEntry[] = [];
  for (const group of DEPENDENCY_GROUPS)
    collectEntriesFromRecord(
      ownValue(parsed, group),
      source,
      (name) => name,
      found,
    );
  collectEntriesFromRecord(
    ownValue(parsed, "overrides"),
    source,
    overriddenPackageName,
    found,
  );
  return { ok: true, versions: found };
}

export function collectLockedVersions(
  jsoncText: string,
  source: string,
): CollectResult {
  let parsed: unknown;
  try {
    parsed = Bun.JSONC.parse(jsoncText);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, detail: `${source} is not valid JSONC: ${detail}` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    return { ok: false, detail: `${source} root value must be an object.` };
  const found: PackageVersionEntry[] = [];
  for (const [, tuple] of ownEntries(ownValue(parsed, "packages"))) {
    if (!Array.isArray(tuple) || typeof tuple[0] !== "string") continue;
    const resolved = splitPackageAtVersion(tuple[0]);
    if (resolved !== null)
      found.push({ name: resolved[0], version: resolved[1], source });
  }
  return { ok: true, versions: found };
}

export function collectMiseBunVersion(
  text: string,
  source: string,
): CollectResult {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      detail: `${source} is not valid TOML: ${message.split(/\r?\n/)[0] ?? message}`,
    };
  }
  const tools = ownValue(parsed, "tools");
  const bun = ownValue(tools, "bun");
  if (typeof bun !== "string" || !EXACT_VERSION.test(bun))
    return {
      ok: false,
      detail: `${source} [tools].bun must be an exact x.y.z version, got ${JSON.stringify(bun)}`,
    };
  return {
    ok: true,
    versions: [{ name: "bun", version: bun, source }],
  };
}

export function diffNewVersions(
  base: readonly PackageVersionEntry[],
  current: readonly PackageVersionEntry[],
): readonly NewPackageVersion[] {
  const baseKeys = new Set<string>(
    base.map((entry) => `${entry.name}@${entry.version}`),
  );
  const grouped = new Map<
    string,
    {
      readonly name: string;
      readonly version: string;
      readonly sources: Set<string>;
    }
  >();
  for (const entry of current) {
    const key = `${entry.name}@${entry.version}`;
    if (baseKeys.has(key)) continue;
    const existing = grouped.get(key);
    if (existing !== undefined) {
      existing.sources.add(entry.source);
    } else {
      grouped.set(key, {
        name: entry.name,
        version: entry.version,
        sources: new Set([entry.source]),
      });
    }
  }
  return [...grouped.values()]
    .map((entry) => ({
      name: entry.name,
      version: entry.version,
      sources: [...entry.sources].sort(compareText),
    }))
    .sort((left, right) => {
      const byName = compareText(left.name, right.name);
      return byName !== 0 ? byName : compareText(left.version, right.version);
    });
}

export function judgeReleaseAgeWait(
  publishedAt: string,
  nowMs: number,
  wait: ReleaseAgeWait,
): JudgeResult {
  const publishedAtMs = Date.parse(publishedAt);
  if (Number.isNaN(publishedAtMs))
    return {
      ok: false,
      detail: `publish time ${JSON.stringify(publishedAt)} is not a valid timestamp.`,
    };
  const allowedAtMs = publishedAtMs + wait.milliseconds;
  return {
    ok: true,
    allowed: nowMs >= allowedAtMs,
    publishedAt: new Date(publishedAtMs).toISOString(),
    allowedAt: new Date(allowedAtMs).toISOString(),
  };
}
