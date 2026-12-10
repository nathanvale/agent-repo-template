import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fileSizeHitsAtCommit,
  fileSizeRecordedHitsFile,
} from "../../../scripts/check-file-size.ts";
import { CliError, decodeUtf8Strict } from "../../shared/cli-error.ts";
import { PIN_SETTINGS } from "../../shared/recipe.ts";
import { readCommittedBytesAt, runGitText } from "../git.ts";
import type { ProcessEnvMap } from "../../shared/git-environment.ts";
import {
  asRecord,
  decodeJsonObjectBytes,
  readWorktreeFileBytes,
} from "./growth.ts";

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

const TEMPLATE_RECORDED_HITS_DIR = `${PIN_SETTINGS.from}/recorded-hits`;
const TEMPLATE_FILE_SIZE_HITS_PATH = `${PIN_SETTINGS.from}/${fileSizeRecordedHitsFile}`;

export interface TemplateRecordedHitsSource {
  readonly templateRoot: string;
  readonly targetCommit: string;
  readonly env: ProcessEnvMap;
}

function readTemplateRecordedHitsObject(
  request: TemplateRecordedHitsSource,
  shippedPath: string,
  errorCode: string,
): Readonly<Record<string, unknown>> {
  const bytes = readCommittedBytesAt(
    request.templateRoot,
    request.targetCommit,
    shippedPath,
    request.env,
  );
  if (bytes === undefined) return {};
  const targetShort = request.targetCommit.slice(0, 7);
  const label = `${shippedPath} at ${targetShort}`;
  const repair = `fix ${shippedPath} at template commit ${targetShort}, then rerun`;
  const text = decodeUtf8Strict(bytes, label);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CliError(
      errorCode,
      `${label} is not valid JSON`,
      repair,
      1,
      false,
    );
  }
  const record = asRecord(parsed);
  if (record === undefined) {
    throw new CliError(
      errorCode,
      `${label} must be a JSON object`,
      repair,
      1,
      false,
    );
  }
  return record;
}

function listShippedRecordedHitsPaths(
  request: TemplateRecordedHitsSource,
): readonly string[] {
  const targetShort = request.targetCommit.slice(0, 7);
  const listed = runGitText(
    request.templateRoot,
    [
      "ls-tree",
      "-r",
      "--name-only",
      request.targetCommit,
      "--",
      TEMPLATE_RECORDED_HITS_DIR,
    ],
    {
      code: "template_recorded_hits_list_failed",
      message: `cannot list ${TEMPLATE_RECORDED_HITS_DIR} at ${targetShort}`,
      repair: `check template commit ${targetShort} in ${request.templateRoot}, then rerun`,
    },
    { env: request.env },
  );
  if (listed === "") return [];
  return listed.split("\n").filter((entry) => entry.endsWith(".json"));
}

export function checkTemplateRecordedHits(
  request: TemplateRecordedHitsSource,
): void {
  for (const shippedPath of listShippedRecordedHitsPaths(request)) {
    const errorCode =
      shippedPath === TEMPLATE_FILE_SIZE_HITS_PATH
        ? "template_file_size_hits_invalid"
        : "template_recorded_hits_invalid";
    readTemplateRecordedHitsObject(request, shippedPath, errorCode);
  }
}

function readTemplateFileSizeHits(
  request: BaseFileSizeRecordRequest,
): Readonly<Record<string, unknown>> {
  return readTemplateRecordedHitsObject(
    request,
    TEMPLATE_FILE_SIZE_HITS_PATH,
    "template_file_size_hits_invalid",
  );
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
