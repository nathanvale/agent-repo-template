export const EXACT_VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export type BunVersion = string & { readonly __brand: "BunVersion" };
export type BunSupportFloor = string & { readonly __brand: "BunSupportFloor" };

const FLOOR_PREFIX = ">=";
const UPPER_MAJOR_BOUND = /^ <(\d+)\.0\.0$/;

function parseFloorParts(
  value: string,
):
  | { readonly minVersion: BunVersion; readonly upperMajor?: number }
  | undefined {
  if (!value.startsWith(FLOOR_PREFIX)) return undefined;
  const rest = value.slice(FLOOR_PREFIX.length);
  const space = rest.indexOf(" ");
  const minPart = space < 0 ? rest : rest.slice(0, space);
  if (!isBunVersion(minPart)) return undefined;
  if (space < 0) return { minVersion: minPart };
  const bound = UPPER_MAJOR_BOUND.exec(rest.slice(space));
  if (bound === null) return undefined;
  const minMajor = Number(minPart.split(".")[0]);
  const upperMajor = Number(bound[1]);
  if (!Number.isSafeInteger(minMajor) || upperMajor !== minMajor + 1)
    return undefined;
  return { minVersion: minPart, upperMajor };
}

export function isBunVersion(value: string): value is BunVersion {
  return EXACT_VERSION.test(value);
}

export function isBunSupportFloor(value: string): value is BunSupportFloor {
  return parseFloorParts(value) !== undefined;
}

export function supportFloorVersion(supportFloor: BunSupportFloor): BunVersion {
  const parsed = parseFloorParts(supportFloor);
  if (parsed === undefined)
    throw new Error(`Invalid BunSupportFloor: ${supportFloor}`);
  const withoutBuild =
    /^[^+]+/.exec(parsed.minVersion)?.[0] ?? parsed.minVersion;
  if (!isBunVersion(withoutBuild))
    throw new Error(`Invalid BunSupportFloor: ${supportFloor}`);
  return withoutBuild;
}

export type ReadBunSupportFloorResult =
  | {
      readonly ok: true;
      readonly supportFloor: BunSupportFloor;
      readonly minBun: BunVersion;
    }
  | {
      readonly ok: false;
      readonly reason: "missing" | "not-range" | "malformed";
      readonly raw?: string | undefined;
      readonly detail: string;
    };

function ownField(value: unknown, key: string): unknown {
  return typeof value === "object" &&
    value !== null &&
    Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;
}

export function readBunSupportFloor(
  packageJson: unknown,
): ReadBunSupportFloorResult {
  const declared = ownField(
    ownField(packageJson, "devEngines"),
    "packageManager",
  );
  const managers: readonly unknown[] = Array.isArray(declared)
    ? declared
    : [declared];
  const bun = managers.find((manager) => ownField(manager, "name") === "bun");
  const version = ownField(bun, "version");
  const onFail = ownField(bun, "onFail");
  if (typeof version !== "string" || version === "" || onFail !== "error")
    return {
      ok: false,
      reason: "missing",
      detail:
        'package.json has no Bun Support floor in devEngines.packageManager.version (expected name "bun", version ">=<version>", onFail "error").',
    };
  if (!version.startsWith(FLOOR_PREFIX))
    return {
      ok: false,
      reason: "not-range",
      raw: version,
      detail: `package.json devEngines.packageManager.version is ${JSON.stringify(version)}, which must start with ">=" (for example ">=1.4.5").`,
    };
  if (!isBunSupportFloor(version))
    return {
      ok: false,
      reason: "malformed",
      raw: version,
      detail: `package.json devEngines.packageManager.version is ${JSON.stringify(version)}, which is not a valid ">=x.y.z" Support floor.`,
    };
  return {
    ok: true,
    supportFloor: version,
    minBun: supportFloorVersion(version),
  };
}

export function readPackageJsonSupportFloor(
  packageJsonText: string | null,
): ReadBunSupportFloorResult {
  if (packageJsonText === null)
    return {
      ok: false,
      reason: "missing",
      detail:
        "package.json is missing, so devEngines.packageManager.version has no Bun Support floor.",
    };
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJsonText);
  } catch {
    return {
      ok: false,
      reason: "malformed",
      detail:
        "package.json is not valid JSON, so devEngines.packageManager.version cannot be read.",
    };
  }
  return readBunSupportFloor(parsed);
}
