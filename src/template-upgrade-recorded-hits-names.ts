import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  declarationHits,
  readGlossary,
  recordedHitsFile,
} from "../scripts/glossary.ts";
import { repositoryGlossaryText } from "../scripts/glossary-map.ts";
import {
  declarationMatchesWord,
  followReexports,
  indexDeclarationsByKey,
  publicDeclarations,
  publicDeclarationsAtCommit,
} from "../scripts/public-declarations.ts";
import { publicSurfaceFile, surfaceTexts } from "../scripts/public-surface.ts";
import type { ProcessEnvMap } from "./template-upgrade-git.ts";
import { recordBaseFileSizeHits } from "./template-upgrade-recorded-hits-file-size.ts";
import {
  asRecord,
  decodeJsonObjectBytes,
  readWorktreeFileBytes,
} from "./template-upgrade-recorded-hits-growth.ts";

const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

interface BaseNameHitsRecordRequest {
  readonly worktree: string;
  readonly repository: string;
  readonly repositoryHead: string;
  readonly targetCommit: string;
  readonly env: ProcessEnvMap;
  readonly markPath: string;
  readonly format: (files: readonly string[]) => void;
}

interface RecordedNameHitEntry {
  readonly path: string;
  readonly word: string;
  readonly declaration: string;
  readonly reason: string;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nameRecordingDone(markPath: string): boolean {
  try {
    lstatSync(markPath);
    return true;
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT") return false;
    throw error;
  }
}

function hitKey(path: string, declaration: string, word: string): string {
  return `${path}\0${declaration}\0${word}`;
}

function existingDeclarationHitKeys(hits: readonly unknown[]): Set<string> {
  const keys = new Set<string>();
  for (const item of hits) {
    const record = asRecord(item);
    if (record === undefined) continue;
    if (
      typeof record.path === "string" &&
      typeof record.declaration === "string" &&
      typeof record.word === "string"
    ) {
      keys.add(hitKey(record.path, record.declaration, record.word));
    }
  }
  return keys;
}

function predatingDeclarationHits(
  request: BaseNameHitsRecordRequest,
  existingKeys: ReadonlySet<string>,
): RecordedNameHitEntry[] {
  const { surface, texts, exists, textOf } = surfaceTexts(
    request.worktree,
    false,
  );
  if (texts.size === 0) return [];
  followReexports(request.worktree, texts, surface, exists, textOf);
  const currentDeclarations = publicDeclarations(
    request.worktree,
    texts,
    surface,
  );
  const glossaryText = repositoryGlossaryText(request.worktree, (path) => {
    const bytes = readWorktreeFileBytes(join(request.worktree, path));
    return bytes === undefined ? undefined : UTF8_STRICT.decode(bytes);
  });
  const currentHits = declarationHits(
    currentDeclarations,
    readGlossary(glossaryText),
  );
  if (currentHits.length === 0) return [];

  const baseDeclarations = publicDeclarationsAtCommit(
    request.repository,
    request.repositoryHead,
    surface,
    request.env,
  );
  const byDeclaration = indexDeclarationsByKey(baseDeclarations);
  const targetShort = request.targetCommit.slice(0, 7);
  const reason = `in the public surface before the template upgrade to ${targetShort}`;
  const seen = new Set<string>(existingKeys);
  const added: RecordedNameHitEntry[] = [];
  for (const found of currentHits) {
    const key = hitKey(found.path, found.declaration, found.hit.word);
    if (seen.has(key)) continue;
    if (
      !declarationMatchesWord(
        byDeclaration,
        found.path,
        found.declaration,
        found.hit.word,
      )
    )
      continue;
    seen.add(key);
    added.push({
      path: found.path,
      word: found.hit.word,
      declaration: found.declaration,
      reason,
    });
  }
  return added.sort(
    (left, right) =>
      compareCodeUnits(left.path, right.path) ||
      compareCodeUnits(left.declaration, right.declaration) ||
      compareCodeUnits(left.word, right.word),
  );
}

function recordBaseNameHits(request: BaseNameHitsRecordRequest): void {
  if (nameRecordingDone(request.markPath)) return;
  const listPath = join(request.worktree, recordedHitsFile);
  const existingBytes = readWorktreeFileBytes(listPath);
  if (existingBytes === undefined) return;
  const existing = decodeJsonObjectBytes(existingBytes);
  if (existing === undefined || !Array.isArray(existing.hits)) return;
  if (
    readWorktreeFileBytes(join(request.worktree, "GLOSSARY.md")) ===
      undefined ||
    readWorktreeFileBytes(join(request.worktree, publicSurfaceFile)) ===
      undefined
  )
    return;

  const existingHits: readonly unknown[] = existing.hits;
  const added = predatingDeclarationHits(
    request,
    existingDeclarationHitKeys(existingHits),
  );
  if (added.length === 0) return;

  const updated = {
    ...existing,
    hits: [...existingHits, ...added],
  };
  writeFileSync(listPath, `${JSON.stringify(updated, null, 2)}\n`);
  request.format([recordedHitsFile]);
  writeFileSync(request.markPath, `${request.targetCommit}\n`, { flag: "wx" });
}

export interface BaseUpgradeHitsRequest {
  readonly worktree: string;
  readonly repository: string;
  readonly repositoryHead: string;
  readonly targetCommit: string;
  readonly env: ProcessEnvMap;
  readonly fileSizeMarkPath: string;
  readonly namesMarkPath: string;
  readonly format: (files: readonly string[]) => void;
}

export function recordBaseUpgradeHits(request: BaseUpgradeHitsRequest): void {
  const { fileSizeMarkPath, namesMarkPath, ...shared } = request;
  recordBaseFileSizeHits({ ...shared, markPath: fileSizeMarkPath });
  recordBaseNameHits({ ...shared, markPath: namesMarkPath });
}
