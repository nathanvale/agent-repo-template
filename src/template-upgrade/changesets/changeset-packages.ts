import { join } from "node:path";
import {
  gatedPackage,
  isGatedPath,
  isWorkspaceRepository,
} from "../../../scripts/package-lister.ts";
import { CliError } from "../../shared/cli-error.ts";
import { CHANGESET_FOLDER } from "../../shared/recipe.ts";
import type { ProcessEnvMap } from "../git.ts";
import {
  CONFLICT_MARKER,
  listWorktreePackages,
  readPackageName,
} from "../workspace-packages.ts";
import { readTextIfFile } from "../worktree.ts";

const PACKAGE_FILE = "package.json";
const CHANGESET_CONFIG_PATH = `${CHANGESET_FOLDER}/config.json`;
const NAME_PART = "[a-z0-9~-][a-z0-9._~-]*";
const PACKAGE_NAME = new RegExp(`^(?:@${NAME_PART}/)?${NAME_PART}$`, "i");
const SCOPE_GLOB = new RegExp(`^(@${NAME_PART}/)\\*$`, "i");

export type IgnoredPackage =
  | { readonly kind: "name"; readonly name: string }
  | { readonly kind: "scope"; readonly scope: string };

export interface ChangesetPackagesOptions {
  readonly repository: string;
  readonly worktree: string;
  readonly changedPaths: readonly string[];
  readonly changedFilePatterns: readonly string[];
  readonly ignoredPackages: readonly IgnoredPackage[];
  readonly allowConflictFallback: boolean;
  readonly env: ProcessEnvMap;
}

function matchesChangedFilePatterns(
  path: string,
  patterns: readonly string[],
): boolean {
  const positive = patterns.filter((pattern) => !pattern.startsWith("!"));
  const negative = patterns
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1))
    .filter((pattern) => pattern !== "");
  return (
    positive.some((pattern) => new Bun.Glob(pattern).match(path)) &&
    !negative.some((pattern) => new Bun.Glob(pattern).match(path))
  );
}

function packagePath(path: string, folder: string): string | undefined {
  if (folder === ".") return path;
  return path.startsWith(`${folder}/`)
    ? path.slice(folder.length + 1)
    : undefined;
}

function changedPackage(
  path: string,
  packages: readonly string[],
  patterns: readonly string[],
): string | undefined {
  return (
    gatedPackage(path, packages) ??
    packages.find((folder) => {
      const inside = packagePath(path, folder);
      return (
        inside !== undefined && matchesChangedFilePatterns(inside, patterns)
      );
    })
  );
}

function configInvalidError(message: string, repair: string): CliError {
  return new CliError("changeset_config_invalid", message, repair, 1, false);
}

function parseIgnoredPackage(entry: string, where: string): IgnoredPackage {
  const scope = SCOPE_GLOB.exec(entry)?.[1];
  if (scope !== undefined) return { kind: "scope", scope };
  if (PACKAGE_NAME.test(entry)) return { kind: "name", name: entry };
  throw configInvalidError(
    `${where}: ignore entry ${JSON.stringify(entry)} is not a package name or an "@scope/*" glob, the only forms the upgrade matches as Changesets does`,
    `list each ignored package by its name or as "@scope/*" in ${CHANGESET_CONFIG_PATH}, then rerun`,
  );
}

export function parseIgnoredPackages(
  raw: unknown,
  where: string,
): readonly IgnoredPackage[] {
  if (raw === undefined) return [];
  if (
    !Array.isArray(raw) ||
    !raw.every((entry) => typeof entry === "string" && entry !== "")
  ) {
    throw configInvalidError(
      `${where}: "ignore" must be an array of non-empty strings`,
      'write "ignore" as an array of package names or "@scope/*" globs, such as ["@repo/*"], then rerun',
    );
  }
  return raw.map((entry: string) => parseIgnoredPackage(entry, where));
}

function isIgnored(
  name: string,
  ignoredPackages: readonly IgnoredPackage[],
): boolean {
  return ignoredPackages.some((ignored) => {
    switch (ignored.kind) {
      case "name":
        return name === ignored.name;
      case "scope": {
        const rest = name.slice(ignored.scope.length);
        return (
          name.startsWith(ignored.scope) &&
          rest !== "" &&
          !rest.startsWith(".") &&
          !rest.includes("/")
        );
      }
      default: {
        const unhandled: never = ignored;
        return unhandled;
      }
    }
  });
}

function packageMissingError(message: string, repair: string): CliError {
  return new CliError("changeset_package_missing", message, repair, 1, false);
}

function parsePackageJsonFields(
  packageText: string,
  root: string,
  allowConflictFallback: boolean,
): Map<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageText);
  } catch {
    if (allowConflictFallback && CONFLICT_MARKER.test(packageText)) {
      return undefined;
    }
    throw packageMissingError(
      `${PACKAGE_FILE} in ${root} is not valid JSON`,
      `fix ${PACKAGE_FILE} so it is a valid JSON object with a non-empty "name", then rerun`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw packageMissingError(
      `${PACKAGE_FILE} in ${root} must be a JSON object`,
      `fix ${PACKAGE_FILE} so it is a valid JSON object with a non-empty "name", then rerun`,
    );
  }
  return new Map<string, unknown>(Object.entries(parsed));
}

async function readRootFields(
  root: string,
  allowConflictFallback: boolean,
): Promise<Map<string, unknown> | undefined> {
  const packageText = await readTextIfFile(join(root, PACKAGE_FILE));
  if (packageText === undefined) {
    throw packageMissingError(
      `cannot read ${PACKAGE_FILE} in ${root} to write a changeset`,
      `restore ${PACKAGE_FILE} with a non-empty "name", then rerun`,
    );
  }
  return parsePackageJsonFields(packageText, root, allowConflictFallback);
}

async function readRootManifest(
  options: ChangesetPackagesOptions,
): Promise<{ readonly fields: Map<string, unknown>; readonly root: string }> {
  const fromWorktree = await readRootFields(
    options.worktree,
    options.allowConflictFallback,
  );
  if (fromWorktree !== undefined) {
    return { fields: fromWorktree, root: options.worktree };
  }
  const fromRepository = await readRootFields(options.repository, false);
  if (fromRepository === undefined) {
    throw packageMissingError(
      `cannot read ${PACKAGE_FILE} in ${options.repository} to write a changeset`,
      `restore ${PACKAGE_FILE} with a non-empty "name", then rerun`,
    );
  }
  return { fields: fromRepository, root: options.repository };
}

function rootPackageName(fields: Map<string, unknown>, root: string): string {
  const name = fields.get("name");
  if (typeof name !== "string" || name.trim() === "") {
    throw packageMissingError(
      `${PACKAGE_FILE} in ${root} does not have a non-empty string "name"`,
      `set a non-empty "name" in ${PACKAGE_FILE}, then rerun`,
    );
  }
  return name;
}

function workspacePackageName(
  options: ChangesetPackagesOptions,
  folder: string,
): string {
  const name = readPackageName(options, folder);
  if (name === undefined) {
    throw packageMissingError(
      `${folder}/${PACKAGE_FILE} in ${options.worktree} does not have a non-empty string "name"`,
      `set a non-empty "name" in ${folder}/${PACKAGE_FILE}, then rerun`,
    );
  }
  return name;
}

function listsRootPackage(fields: Map<string, unknown>): boolean {
  const workspaces = fields.get("workspaces");
  const patterns =
    typeof workspaces === "object" &&
    workspaces !== null &&
    !Array.isArray(workspaces)
      ? new Map<string, unknown>(Object.entries(workspaces)).get("packages")
      : workspaces;
  return (
    Array.isArray(patterns) &&
    patterns.some((pattern) => pattern === "." || pattern === "./")
  );
}

function listedGatedGlobs(fields: Map<string, unknown>): readonly Bun.Glob[] {
  const changesets = fields.get("changesets");
  const patterns: unknown =
    typeof changesets === "object" && changesets !== null
      ? Reflect.get(changesets, "gatedPaths")
      : undefined;
  return Array.isArray(patterns)
    ? patterns
        .filter(
          (pattern: unknown): pattern is string =>
            typeof pattern === "string" && pattern !== "",
        )
        .map((pattern) => new Bun.Glob(pattern))
    : [];
}

function holdingPackage(
  path: string,
  packages: readonly string[],
): string | undefined {
  return packages
    .filter((folder) => packagePath(path, folder) !== undefined)
    .sort((left, right) => right.length - left.length)[0];
}

type RootCarried =
  | { readonly kind: "ignored"; readonly names: readonly string[] }
  | { readonly kind: "listed"; readonly paths: readonly string[] };

function rootMissingError(carried: RootCarried, root: string): CliError {
  if (carried.kind === "ignored") {
    const listed = carried.names.join(", ");
    return packageMissingError(
      `${CHANGESET_CONFIG_PATH} ignores ${listed}, and ${PACKAGE_FILE} in ${root} does not list "." in workspaces, so no package Changesets versions can carry the change`,
      `add "." to workspaces in ${PACKAGE_FILE} so the root package carries an ignored package's change, or remove ${listed} from "ignore" in ${CHANGESET_CONFIG_PATH}, then rerun`,
    );
  }
  return packageMissingError(
    `${carried.paths.join(", ")} matches changesets.gatedPaths in ${PACKAGE_FILE}, and ${PACKAGE_FILE} in ${root} does not list "." in workspaces, so no package Changesets versions can carry the change`,
    `add "." to workspaces in ${PACKAGE_FILE} so the root package carries a listed gated path's change, or move the path into a Workspace package, then rerun`,
  );
}

async function rootPackageCarrying(
  options: ChangesetPackagesOptions,
  carried: RootCarried,
): Promise<string> {
  const { fields, root } = await readRootManifest(options);
  if (!listsRootPackage(fields)) throw rootMissingError(carried, root);
  return rootPackageName(fields, root);
}

async function versionedPackageNames(
  options: ChangesetPackagesOptions,
  names: readonly string[],
  listedOutside: readonly string[],
): Promise<readonly string[]> {
  const ignored = (name: string) => isIgnored(name, options.ignoredPackages);
  const ignoredNames = names.filter(ignored);
  const carried: RootCarried | undefined =
    ignoredNames.length > 0
      ? { kind: "ignored", names: ignoredNames }
      : listedOutside.length > 0
        ? { kind: "listed", paths: listedOutside }
        : undefined;
  if (carried === undefined) return names;
  const rootName = await rootPackageCarrying(options, carried);
  return [
    ...new Set([
      ...names.map((name) => (ignored(name) ? rootName : name)),
      ...(listedOutside.length === 0 ? [] : [rootName]),
    ]),
  ];
}

async function listedGatedPaths(
  options: ChangesetPackagesOptions,
  paths: readonly string[],
): Promise<readonly string[]> {
  if (paths.length === 0) return [];
  const globs = listedGatedGlobs((await readRootManifest(options)).fields);
  return paths.filter((path) => globs.some((glob) => glob.match(path)));
}

export async function readChangesetPackages(
  options: ChangesetPackagesOptions,
): Promise<readonly string[] | undefined> {
  const packages = listWorktreePackages(options);
  const changedFolders = new Set<string>();
  const ungated: string[] = [];
  let gated = false;
  for (const path of options.changedPaths) {
    const folder = changedPackage(path, packages, options.changedFilePatterns);
    if (folder !== undefined) changedFolders.add(folder);
    if (folder !== undefined || isGatedPath(path, packages)) gated = true;
    else ungated.push(path);
  }
  const listed = await listedGatedPaths(options, ungated);
  if (!gated && listed.length === 0) return undefined;
  if (!isWorkspaceRepository(packages)) {
    const { fields, root } = await readRootManifest(options);
    return [rootPackageName(fields, root)];
  }
  const listedOutside: string[] = [];
  for (const path of listed) {
    const folder = holdingPackage(path, packages);
    if (folder === undefined) listedOutside.push(path);
    else changedFolders.add(folder);
  }
  return await versionedPackageNames(
    options,
    [...changedFolders]
      .sort()
      .map((folder) => workspacePackageName(options, folder)),
    listedOutside,
  );
}
