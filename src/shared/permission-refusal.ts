import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CliError } from "./cli-error.ts";
import { formatCommandPath } from "./command-path.ts";

const PERMISSION_ERROR_CODES: ReadonlySet<unknown> = new Set([
  "EPERM",
  "EACCES",
]);
const GIT_PERMISSION_PATTERN =
  /'([^']+)': (?:Operation not permitted|Permission denied)$/m;
const QUOTED_PATH_PATTERN = /'([^']+)'/;

type RefusedAccess = "read" | "read and write" | "run";

function permissionRefusal(
  step: string,
  refusedPath: string | undefined,
  access: RefusedAccess,
  detail: string,
): CliError {
  if (refusedPath === undefined) {
    return new CliError(
      "permission_refused",
      `${step}: refused permission: ${detail}`,
      "rerun outside the sandbox",
      1,
      false,
    );
  }
  const target = formatCommandPath(refusedPath);
  const grant =
    access === "run"
      ? `allow this process to run ${target}`
      : `grant ${access} access to ${target}`;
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
  fallbackPath: string | undefined,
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
  if (!(error instanceof Error)) return undefined;
  const syscall: unknown = Reflect.get(error, "syscall");
  if (typeof syscall !== "string" || !syscall.includes("spawn")) {
    return undefined;
  }
  const named = QUOTED_PATH_PATTERN.exec(error.message)?.[1];
  return permissionRefusalOf(error, "spawn", named, "run");
}

export function refuseGitPermission(
  step: string,
  cwd: string,
  detail: string,
  access: "read" | "read and write" = "read and write",
): void {
  const refusedPath = GIT_PERMISSION_PATTERN.exec(detail)?.[1];
  if (refusedPath === undefined) return;
  throw permissionRefusal(step, resolve(cwd, refusedPath), access, detail);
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
