import { join } from "node:path";
import {
  gatedPackage,
  isGatedPath,
  isWorkspaceRepository,
} from "../../../scripts/package-lister.ts";
import { CliError } from "../../shared/cli-error.ts";
import type { ProcessEnvMap } from "../git.ts";
import {
  CONFLICT_MARKER,
  listWorktreePackages,
  readPackageName,
} from "../workspace-packages.ts";
import { readTextIfFile } from "../worktree.ts";

const PACKAGE_FILE = "package.json";

export interface ChangesetPackagesOptions {
  readonly repository: string;
  readonly worktree: string;
  readonly changedPaths: readonly string[];
  readonly changedFilePatterns: readonly string[];
  readonly ignoredPackages: readonly string[];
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

async function versionedPackageNames(
  options: ChangesetPackagesOptions,
  names: readonly string[],
): Promise<readonly string[]> {
  const globs = options.ignoredPackages.map((pattern) => new Bun.Glob(pattern));
  const ignored = (name: string) => globs.some((glob) => glob.match(name));
  if (!names.some(ignored)) return names;
  const { fields, root } = await readRootManifest(options);
  const rootName = rootPackageName(fields, root);
  return [...new Set(names.map((name) => (ignored(name) ? rootName : name)))];
}

export async function readChangesetPackages(
  options: ChangesetPackagesOptions,
): Promise<readonly string[] | undefined> {
  const packages = listWorktreePackages(options);
  const changedFolders = new Set<string>();
  let gated = false;
  for (const path of options.changedPaths) {
    const folder = changedPackage(path, packages, options.changedFilePatterns);
    if (folder !== undefined) changedFolders.add(folder);
    gated ||= folder !== undefined || isGatedPath(path, packages);
  }
  if (!gated) return undefined;
  if (!isWorkspaceRepository(packages)) {
    const { fields, root } = await readRootManifest(options);
    return [rootPackageName(fields, root)];
  }
  return await versionedPackageNames(
    options,
    [...changedFolders]
      .sort()
      .map((folder) => workspacePackageName(options, folder)),
  );
}
