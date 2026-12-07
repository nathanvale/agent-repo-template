import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fileSizeHitsAtCommit,
  fileSizeRecordedHitsFile,
} from "../scripts/check-file-size.ts";
import type { ProcessEnvMap } from "./template-upgrade-git.ts";
import {
  decodeJsonObjectBytes,
  readWorktreeFileBytes,
} from "./template-upgrade-recorded-hits-growth.ts";

export interface BaseFileSizeRecordRequest {
  readonly worktree: string;
  readonly repository: string;
  readonly repositoryHead: string;
  readonly targetCommit: string;
  readonly env: ProcessEnvMap;
  readonly markPath: string;
  readonly format: (files: readonly string[]) => void;
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function fileSizeRecordingDone(markPath: string): boolean {
  try {
    lstatSync(markPath);
    return true;
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT") return false;
    throw error;
  }
}

const TEMPLATE_FILE_SIZE_HITS_PATH = join(
  import.meta.dir,
  "../generated-repository/settings",
  fileSizeRecordedHitsFile,
);

function readTemplateFileSizeHits(): Readonly<Record<string, unknown>> {
  const bytes = readWorktreeFileBytes(TEMPLATE_FILE_SIZE_HITS_PATH);
  if (bytes === undefined) return {};
  return decodeJsonObjectBytes(bytes) ?? {};
}

export function recordBaseFileSizeHits(
  request: BaseFileSizeRecordRequest,
): void {
  if (fileSizeRecordingDone(request.markPath)) return;
  const listPath = join(request.worktree, fileSizeRecordedHitsFile);
  const existingBytes = readWorktreeFileBytes(listPath);
  if (existingBytes === undefined) return;
  const existing = decodeJsonObjectBytes(existingBytes);
  if (existing === undefined) return;

  const baseOversized = fileSizeHitsAtCommit(
    request.repository,
    request.repositoryHead,
    request.env,
  );
  const entries = new Map<string, unknown>(Object.entries(existing));
  const targetShort = request.targetCommit.slice(0, 7);
  let added = false;
  for (const [path, tokens] of [...baseOversized.entries()].sort((a, b) =>
    comparePaths(a[0], b[0]),
  )) {
    if (entries.has(path)) continue;
    if (readWorktreeFileBytes(join(request.worktree, path)) === undefined)
      continue;
    entries.set(path, {
      lifetime: "temporary",
      reason: `over the limit before the template upgrade to ${targetShort}`,
      tokens,
    });
    added = true;
  }
  for (const [path, hit] of Object.entries(readTemplateFileSizeHits()).sort(
    (a, b) => comparePaths(a[0], b[0]),
  )) {
    if (entries.has(path)) continue;
    if (readWorktreeFileBytes(join(request.worktree, path)) === undefined)
      continue;
    entries.set(path, hit);
    added = true;
  }
  if (!added) return;

  const sorted = [...entries.entries()].sort((a, b) =>
    comparePaths(a[0], b[0]),
  );
  writeFileSync(
    listPath,
    `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`,
  );
  request.format([fileSizeRecordedHitsFile]);
  writeFileSync(request.markPath, `${request.targetCommit}\n`, { flag: "wx" });
}
