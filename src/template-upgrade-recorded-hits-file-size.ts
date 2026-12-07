import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fileSizeHitsAtCommit,
  fileSizeRecordedHitsFile,
} from "../scripts/check-file-size.ts";
import { CliError } from "./cli-error.ts";
import { PIN_SETTINGS } from "./recipe.ts";
import {
  decodeUtf8Strict,
  type ProcessEnvMap,
  readCommittedBytesAt,
} from "./template-upgrade-git.ts";
import {
  asRecord,
  decodeJsonObjectBytes,
  readWorktreeFileBytes,
} from "./template-upgrade-recorded-hits-growth.ts";

export interface BaseFileSizeRecordRequest {
  readonly worktree: string;
  readonly templateRoot: string;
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

const TEMPLATE_FILE_SIZE_HITS_PATH = `${PIN_SETTINGS.from}/${fileSizeRecordedHitsFile}`;

function readTemplateFileSizeHits(
  request: BaseFileSizeRecordRequest,
): Readonly<Record<string, unknown>> {
  const bytes = readCommittedBytesAt(
    request.templateRoot,
    request.targetCommit,
    TEMPLATE_FILE_SIZE_HITS_PATH,
    request.env,
  );
  if (bytes === undefined) return {};
  const targetShort = request.targetCommit.slice(0, 7);
  const label = `${TEMPLATE_FILE_SIZE_HITS_PATH} at ${targetShort}`;
  const repair = `fix ${TEMPLATE_FILE_SIZE_HITS_PATH} at template commit ${targetShort}, then rerun`;
  const text = decodeUtf8Strict(bytes, label);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CliError(
      "template_file_size_hits_invalid",
      `${label} is not valid JSON`,
      repair,
      1,
      false,
    );
  }
  const record = asRecord(parsed);
  if (record === undefined) {
    throw new CliError(
      "template_file_size_hits_invalid",
      `${label} must be a JSON object`,
      repair,
      1,
      false,
    );
  }
  return record;
}

export function recordBaseFileSizeHits(
  request: BaseFileSizeRecordRequest,
): void {
  if (fileSizeRecordingDone(request.markPath)) return;
  const listPath = join(request.worktree, fileSizeRecordedHitsFile);
  const existingBytes = readWorktreeFileBytes(listPath);
  if (existingBytes === undefined) return;
  const templateHits = readTemplateFileSizeHits(request);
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
  const candidates: [string, unknown][] = [
    ...[...baseOversized.entries()].map(([path, tokens]): [string, unknown] => [
      path,
      {
        lifetime: "temporary",
        reason: `over the limit before the template upgrade to ${targetShort}`,
        tokens,
      },
    ]),
    ...Object.entries(templateHits),
  ].sort((a, b) => comparePaths(a[0], b[0]));

  for (const [path, hit] of candidates) {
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
