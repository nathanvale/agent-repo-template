import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessEnvMap } from "../git.ts";
import { runWorktreeStep } from "../worktree.ts";
import { decodeJsonObjectBytes, readWorktreeFileBytes } from "./growth.ts";
import { keepBaseHealthKeys } from "./health.ts";

export function formatRewrittenFiles(
  worktree: string,
  files: readonly string[],
  timeoutMilliseconds: number,
  env: ProcessEnvMap,
): void {
  if (files.length === 0) return;
  const biomeBin = join(worktree, "node_modules/.bin/biome");
  if (!existsSync(biomeBin)) return;
  runWorktreeStep({
    worktree,
    command: [biomeBin, "format", "--write", ...files],
    label: "biome format --write",
    timeoutMilliseconds,
    env,
  });
}

export function keepIdentityOnly(
  worktree: string,
  snapshots: ReadonlyMap<string, Uint8Array | undefined>,
  timeoutMilliseconds: number,
  env: ProcessEnvMap,
): void {
  const rewritten: string[] = [];
  for (const [file, beforeBytes] of snapshots) {
    const fullPath = join(worktree, file);
    if (beforeBytes === undefined) {
      rmSync(fullPath, { force: true });
      continue;
    }
    const afterBytes = readWorktreeFileBytes(fullPath);
    const beforeObj = decodeJsonObjectBytes(beforeBytes);
    const afterObj =
      afterBytes === undefined ? undefined : decodeJsonObjectBytes(afterBytes);
    if (
      beforeObj !== undefined &&
      afterObj !== undefined &&
      Object.hasOwn(afterObj, "analysis_identity") &&
      JSON.stringify(beforeObj.analysis_identity) !==
        JSON.stringify(afterObj.analysis_identity)
    ) {
      const updated = Object.fromEntries(
        Object.entries(beforeObj).map(([key, value]) =>
          key === "analysis_identity"
            ? [key, afterObj.analysis_identity]
            : [key, value],
        ),
      );
      if (!Object.hasOwn(updated, "analysis_identity")) {
        updated.analysis_identity = afterObj.analysis_identity;
      }
      writeFileSync(fullPath, `${JSON.stringify(updated, null, 2)}\n`);
      rewritten.push(file);
    } else {
      writeFileSync(fullPath, beforeBytes);
    }
  }
  formatRewrittenFiles(worktree, rewritten, timeoutMilliseconds, env);
}

export function dropAdvisoryAdditions(
  worktree: string,
  snapshots: ReadonlyMap<string, Uint8Array | undefined>,
  timeoutMilliseconds: number,
  env: ProcessEnvMap,
): void {
  const rewritten: string[] = [];
  for (const [file, beforeBytes] of snapshots) {
    if (beforeBytes === undefined) continue;
    const fullPath = join(worktree, file);
    const afterBytes = readWorktreeFileBytes(fullPath);
    if (afterBytes === undefined) continue;
    const beforeObj = decodeJsonObjectBytes(beforeBytes);
    const afterObj = decodeJsonObjectBytes(afterBytes);
    if (beforeObj === undefined || afterObj === undefined) continue;
    const dropped = keepBaseHealthKeys(beforeObj, afterObj);
    if (dropped === undefined) continue;
    if (dropped.equalToBefore) {
      writeFileSync(fullPath, beforeBytes);
    } else {
      writeFileSync(fullPath, `${JSON.stringify(dropped.restored, null, 2)}\n`);
      rewritten.push(file);
    }
  }
  formatRewrittenFiles(worktree, rewritten, timeoutMilliseconds, env);
}
