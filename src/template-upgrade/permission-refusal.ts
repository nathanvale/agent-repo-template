import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CliError } from "../shared/cli-error.ts";
import { formatCommandPath } from "./command-path.ts";

const PERMISSION_ERROR_CODES: ReadonlySet<unknown> = new Set([
  "EPERM",
  "EACCES",
]);
const GIT_PERMISSION_PATTERN =
  /'([^']+)': (?:Operation not permitted|Permission denied)$/m;

type RefusedAccess = "read" | "read and write" | "run";

function permissionRefusal(
  step: string,
  refusedPath: string,
  access: RefusedAccess,
  detail: string,
): CliError {
  const grant =
    access === "run"
      ? `allow this process to run ${formatCommandPath(refusedPath)}`
      : `grant ${access} access to ${formatCommandPath(refusedPath)}`;
  return new CliError(
    "permission_refused",
    `${step}: refused permission at ${refusedPath}: ${detail}`,
    `rerun outside the sandbox, or ${grant}, then rerun`,
    1,
    false,
  );
}

function permissionRefusalOf(
  error: unknown,
  step: string,
  fallbackPath: string,
  access: RefusedAccess,
): CliError | undefined {
  if (!(error instanceof Error)) return undefined;
  if (!PERMISSION_ERROR_CODES.has(Reflect.get(error, "code"))) return undefined;
  const refusedPath: unknown = Reflect.get(error, "path");
  return permissionRefusal(
    step,
    typeof refusedPath === "string" && refusedPath !== ""
      ? refusedPath
      : fallbackPath,
    access,
    error.message,
  );
}

export function spawnRefusalOf(error: unknown): CliError | undefined {
  const syscall: unknown =
    error instanceof Error ? Reflect.get(error, "syscall") : undefined;
  return typeof syscall === "string" && syscall.includes("spawn")
    ? permissionRefusalOf(error, "spawn", "", "run")
    : undefined;
}

export function refuseGitPermission(
  step: string,
  cwd: string,
  detail: string,
): void {
  const refusedPath = GIT_PERMISSION_PATTERN.exec(detail)?.[1];
  if (refusedPath === undefined) return;
  throw permissionRefusal(
    step,
    resolve(cwd, refusedPath),
    "read and write",
    detail,
  );
}

export function refuseUnreadableGitLocation(repository: string): void {
  const gitEntry = join(repository, ".git");
  let refusal: CliError | undefined;
  try {
    if (!lstatSync(gitEntry).isFile()) {
      readdirSync(gitEntry);
      return;
    }
    const gitdir = /^gitdir: (.+)$/m.exec(readFileSync(gitEntry, "utf8"))?.[1];
    if (gitdir !== undefined) readdirSync(resolve(repository, gitdir.trim()));
  } catch (error) {
    refusal = permissionRefusalOf(
      error,
      `reading the git folder of ${repository}`,
      gitEntry,
      "read",
    );
  }
  if (refusal !== undefined) throw refusal;
}
