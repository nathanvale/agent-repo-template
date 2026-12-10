import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isWorkspaceRepository,
  listWorkspacePackages,
} from "../../scripts/package-lister.ts";
import { CliError } from "../shared/cli-error.ts";
import { formatCommandPath, type ProcessEnvMap, runGitCommand } from "./git.ts";

function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

export function readWorktreePackageJson(worktree: string): unknown {
  return readJsonFile(join(worktree, "package.json"));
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
  worktree: string,
  rootManifest: unknown,
  env: ProcessEnvMap,
): readonly string[] {
  let onePackage: boolean;
  try {
    onePackage = !isWorkspaceRepository(
      listWorkspacePackages(rootManifest, []),
    );
  } catch (error) {
    throw workspacesRefusal(worktree, error);
  }
  if (onePackage) return ["."];
  return listWorkspacePackages(
    rootManifest,
    listedWorktreePaths(worktree, env),
    (manifestPath) => readJsonFile(join(worktree, manifestPath)),
  );
}

export function readPackageName(
  worktree: string,
  folder: string,
): string | undefined {
  const manifest = readJsonFile(join(worktree, folder, "package.json"));
  if (typeof manifest !== "object" || manifest === null) return undefined;
  const name: unknown = Reflect.get(manifest, "name");
  return typeof name === "string" && name !== "" ? name : undefined;
}
