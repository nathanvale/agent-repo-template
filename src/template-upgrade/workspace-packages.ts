import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isWorkspaceRepository,
  listWorkspacePackages,
} from "../../scripts/package-lister.ts";
import { CliError } from "../shared/cli-error.ts";
import { formatCommandPath, type ProcessEnvMap, runGitCommand } from "./git.ts";

export const CONFLICT_MARKER = /^<<<<<<< ours\b/m;

export interface WorktreePackagesOptions {
  readonly worktree: string;
  readonly repository: string;
  readonly allowConflictFallback: boolean;
  readonly env: ProcessEnvMap;
}

type PackageJsonSource = Omit<WorktreePackagesOptions, "env">;

function packageJsonRefusal(message: string, path: string): CliError {
  return new CliError(
    "changeset_package_missing",
    message,
    `fix ${path} so it is a valid JSON object with a non-empty "name", then rerun`,
    1,
    false,
  );
}

function readPackageText(root: string, path: string): string | undefined {
  const file = join(root, path);
  if (!existsSync(file)) return undefined;
  try {
    return readFileSync(file, "utf8");
  } catch {
    throw packageJsonRefusal(`cannot read ${path} in ${root}`, path);
  }
}

function readPackageJson(source: PackageJsonSource, path: string): unknown {
  const text = readPackageText(source.worktree, path);
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    if (source.allowConflictFallback && CONFLICT_MARKER.test(text)) {
      return readPackageJson(
        {
          worktree: source.repository,
          repository: source.repository,
          allowConflictFallback: false,
        },
        path,
      );
    }
    throw packageJsonRefusal(
      `${path} in ${source.worktree} is not valid JSON`,
      path,
    );
  }
}

function listedWorktreePaths(worktree: string, env: ProcessEnvMap): string[] {
  const listed = runGitCommand(
    worktree,
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { env },
  );
  if (listed.timedOut || listed.exitCode !== 0) {
    throw new CliError(
      "worktree_status_failed",
      `cannot list the files in ${worktree} to find its Workspace packages`,
      `inspect ${formatCommandPath(worktree)} with git ls-files, then rerun`,
      1,
      false,
    );
  }
  return new TextDecoder("utf-8")
    .decode(listed.stdout)
    .split("\0")
    .filter((path) => path !== "");
}

function workspacesRefusal(worktree: string, error: unknown): CliError {
  const message = error instanceof Error ? error.message : String(error);
  const [cause = message, repair = "fix package.json, then rerun"] =
    message.split(" Repair: ");
  return new CliError(
    "changeset_package_missing",
    `${cause} (in ${worktree})`,
    repair,
    1,
    false,
  );
}

export function listWorktreePackages(
  options: WorktreePackagesOptions,
): readonly string[] {
  const rootManifest = readPackageJson(options, "package.json");
  let onePackage: boolean;
  try {
    onePackage = !isWorkspaceRepository(
      listWorkspacePackages(rootManifest, []),
    );
  } catch (error) {
    throw workspacesRefusal(options.worktree, error);
  }
  if (onePackage) return ["."];
  return listWorkspacePackages(
    rootManifest,
    listedWorktreePaths(options.worktree, options.env),
    (manifestPath) => readPackageJson(options, manifestPath),
  );
}

export function readPackageName(
  options: WorktreePackagesOptions,
  folder: string,
): string | undefined {
  const manifest = readPackageJson(options, `${folder}/package.json`);
  if (typeof manifest !== "object" || manifest === null) return undefined;
  const name: unknown = Reflect.get(manifest, "name");
  return typeof name === "string" && name !== "" ? name : undefined;
}
