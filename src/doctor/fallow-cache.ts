import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

export type FallowCacheCheck = {
  readonly status: "ok" | "WARN";
  readonly check: "cache";
  readonly detail: string;
};

const bytesPerMegabyte = 1024 * 1024;
export const fallowCacheLimitBytes = 512 * bytesPerMegabyte;

const shellSafeWord = /^[\w@%+=:,./-]+$/;

function errorCode(error: unknown): unknown {
  return error instanceof Error && Object.hasOwn(error, "code")
    ? Reflect.get(error, "code")
    : undefined;
}

function shellWord(word: string): string {
  return shellSafeWord.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

// Platform: a file can vanish between readdir and lstat while Fallow prunes its
// cache, so only that race counts as zero bytes; any other error is unreadable.
function fileBytes(path: string): number {
  try {
    return lstatSync(path).size;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return 0;
    throw error;
  }
}

function folderBytes(path: string): number {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) total += folderBytes(child);
    else if (entry.isFile()) total += fileBytes(child);
  }
  return total;
}

function megabytes(bytes: number): string {
  return `${String(Math.ceil(bytes / bytesPerMegabyte))} MB`;
}

export function fallowCache(root: string): FallowCacheCheck {
  const folder = join(root, ".fallow");
  let bytes: number;
  try {
    bytes = folderBytes(folder);
  } catch (error) {
    if (errorCode(error) === "ENOENT")
      return {
        status: "ok",
        check: "cache",
        detail: `${folder} does not exist yet.`,
      };
    const reason = error instanceof Error ? error.message : String(error);
    return {
      status: "WARN",
      check: "cache",
      detail: `${folder} could not be read, so its size is unknown (${reason}). Repair: fix the permissions on ${folder}, or run bunx fallow audit-cache prune --root ${shellWord(root)}.`,
    };
  }
  if (bytes > fallowCacheLimitBytes)
    return {
      status: "WARN",
      check: "cache",
      detail: `${folder} holds ${megabytes(bytes)}, above ${megabytes(fallowCacheLimitBytes)}. Repair: bunx fallow audit-cache prune --root ${shellWord(root)}`,
    };
  return {
    status: "ok",
    check: "cache",
    detail: `${folder} holds ${megabytes(bytes)}, within ${megabytes(fallowCacheLimitBytes)}.`,
  };
}
