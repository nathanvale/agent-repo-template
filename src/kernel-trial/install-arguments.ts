import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const exactVersion = /^(?:npm:(.+)@)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

function stringRecord(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

function exactChildDependencies(
  entry: unknown,
): readonly (readonly [string, string])[] {
  if (!Array.isArray(entry)) return [];
  const meta: unknown = entry[2];
  if (typeof meta !== "object" || meta === null) return [];
  const deps = stringRecord(Reflect.get(meta, "dependencies"));
  const optional = stringRecord(Reflect.get(meta, "optionalDependencies"));
  return [...Object.entries(deps), ...Object.entries(optional)];
}

function readLockedPackagesFromPaths(
  candidates: readonly string[],
): object | undefined {
  const lockfilePath = candidates.find((candidate) => existsSync(candidate));
  if (lockfilePath === undefined) return undefined;
  const parsed: unknown = Bun.JSONC.parse(readFileSync(lockfilePath, "utf8"));
  const packages: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "packages")
      : undefined;
  return typeof packages === "object" && packages !== null
    ? packages
    : undefined;
}

function readInstalledPackageDeps(
  nodeModulesDirs: readonly string[],
  name: string,
): readonly (readonly [string, string])[] {
  for (const dir of nodeModulesDirs) {
    const manifestPath = join(dir, name, "package.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof parsed !== "object" || parsed === null) continue;
      const deps = stringRecord(Reflect.get(parsed, "dependencies"));
      const optional = stringRecord(
        Reflect.get(parsed, "optionalDependencies"),
      );
      return [...Object.entries(deps), ...Object.entries(optional)];
    } catch {
      continue;
    }
  }
  return [];
}

function collectExactPinnedNames(
  direct: Readonly<Record<string, string>>,
  lockedPackages: object | undefined,
  nodeModulesDirs: readonly string[] = [],
): string[] {
  const visited = new Set<string>();
  const exempt = new Set<string>();
  const queue: string[] = [];
  const enqueueExact = (name: string, spec: string) => {
    if (name === "" || name === "agent-cli-kernel") return;
    const matched = exactVersion.exec(spec);
    if (matched === null) return;
    const packageName = matched[1] ?? name;
    exempt.add(packageName);
    if (!visited.has(name)) {
      visited.add(name);
      queue.push(name);
    }
  };
  for (const [name, spec] of Object.entries(direct)) enqueueExact(name, spec);
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    const fromLock =
      lockedPackages !== undefined && Object.hasOwn(lockedPackages, current)
        ? exactChildDependencies(Reflect.get(lockedPackages, current))
        : [];
    const children =
      fromLock.length > 0
        ? fromLock
        : readInstalledPackageDeps(nodeModulesDirs, current);
    for (const [child, spec] of children) enqueueExact(child, spec);
  }
  return [...exempt].sort();
}

export function exactPinnedInstallArgs(
  folder: string,
  extraArgs: readonly string[] = [],
  fallbackLockfileDirs: readonly string[] = [],
): string[] {
  const manifestPath = join(folder, "package.json");
  if (!existsSync(manifestPath)) return ["install", ...extraArgs];
  try {
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest !== "object" || manifest === null)
      return ["install", ...extraArgs];
    const direct = {
      ...stringRecord(Reflect.get(manifest, "dependencies")),
      ...stringRecord(Reflect.get(manifest, "devDependencies")),
    };
    const lockfilePaths = [
      join(folder, "bun.lock"),
      ...fallbackLockfileDirs.map((dir) => join(dir, "bun.lock")),
    ];
    const nodeModulesDirs = [
      join(folder, "node_modules"),
      ...fallbackLockfileDirs.map((dir) => join(dir, "node_modules")),
      join(import.meta.dir, "../../node_modules"),
    ];
    const names = collectExactPinnedNames(
      direct,
      readLockedPackagesFromPaths(lockfilePaths),
      nodeModulesDirs,
    );
    return names.length === 0
      ? ["install", ...extraArgs]
      : [
          "install",
          ...extraArgs,
          `--minimum-release-age-excludes=${names.join(",")}`,
        ];
  } catch {
    return ["install", ...extraArgs];
  }
}

export function kernelTrialInstallArgs(): string[] {
  return exactPinnedInstallArgs(
    join(import.meta.dir, "../../generated-repository/settings"),
    [],
    [
      join(import.meta.dir, "../../generated-repository"),
      join(import.meta.dir, "../.."),
    ],
  );
}
