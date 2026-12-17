import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type RefusalLine,
  refusalDocsUrl,
  refusalLine,
} from "../../scripts/refusal-entry.ts";
import { CHANGESET_FOLDER, OLD_RECORDED_HITS_FILES } from "../shared/recipe.ts";
import { strictUtf8Decoder as STRICT_UTF8 } from "../../scripts/strict-text.ts";
import { lstatIfPresent, type ProcessEnvMap, runGitText } from "./git.ts";
import type { TemplateUpgradeRow } from "./merge/merge.ts";
import { compareCodeUnits } from "./worktree.ts";

const MAX_SCANNED_FILE_BYTES = 10 * 1024 * 1024;

export interface TemplateUpgradeMovedPathReader {
  readonly path: string;
  readonly line: number;
  readonly oldPath: string;
  readonly newPath: string;
  readonly repair: string;
}

export interface FindMovedPathReadersOptions {
  readonly worktree: string;
  readonly rows: readonly TemplateUpgradeRow[];
  readonly env?: ProcessEnvMap;
}

interface ActiveMovedPath {
  readonly oldPath: string;
  readonly newPath: string;
}

function isPathBoundaryChar(char: string | undefined): boolean {
  if (char === undefined) {
    return true;
  }
  return !/[A-Za-z0-9_./-]/.test(char);
}

function hasLeadingPathBoundary(line: string, start: number): boolean {
  if (start === 0) {
    return true;
  }
  const previous = line[start - 1];
  if (previous === "/") {
    const beforeSlash = start >= 2 ? line[start - 2] : undefined;
    if (beforeSlash === ".") {
      return isPathBoundaryChar(start >= 3 ? line[start - 3] : undefined);
    }
    return beforeSlash === undefined || !/[A-Za-z0-9_.-]/.test(beforeSlash);
  }
  return !/[A-Za-z0-9_.-]/.test(previous ?? "");
}

function lineNamesMovedPath(line: string, oldPath: string): boolean {
  let searchFrom = 0;
  while (searchFrom <= line.length - oldPath.length) {
    const index = line.indexOf(oldPath, searchFrom);
    if (index === -1) {
      return false;
    }
    const end = index + oldPath.length;
    if (hasLeadingPathBoundary(line, index) && isPathBoundaryChar(line[end])) {
      return true;
    }
    searchFrom = index + 1;
  }
  return false;
}

function isChangesetPath(relativePath: string): boolean {
  return (
    relativePath === CHANGESET_FOLDER ||
    relativePath.startsWith(`${CHANGESET_FOLDER}/`)
  );
}

function activeMovedPathsFor(
  rows: readonly TemplateUpgradeRow[],
  movedPaths: ReadonlyMap<string, string>,
): readonly ActiveMovedPath[] {
  const activeNewPaths = new Set(
    rows.filter((row) => row.outcome !== "delete").map((row) => row.path),
  );
  const pairs: ActiveMovedPath[] = [];
  for (const [newPath, oldPath] of movedPaths) {
    if (activeNewPaths.has(newPath)) {
      pairs.push({ oldPath, newPath });
    }
  }
  return pairs.sort((left, right) =>
    compareCodeUnits(left.oldPath, right.oldPath),
  );
}

async function readTextFileForScan(
  filePath: string,
): Promise<string | undefined> {
  const stats = await lstatIfPresent(filePath);
  if (
    stats === undefined ||
    !stats.isFile() ||
    stats.size > MAX_SCANNED_FILE_BYTES
  ) {
    return undefined;
  }
  const bytes = await readFile(filePath);
  if (bytes.includes(0)) {
    return undefined;
  }
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}

function scanTextForMovedPaths(
  relativePath: string,
  text: string,
  activeMovedPaths: readonly ActiveMovedPath[],
): readonly TemplateUpgradeMovedPathReader[] {
  const findings: TemplateUpgradeMovedPathReader[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index] ?? "";
    for (const pair of activeMovedPaths) {
      if (lineNamesMovedPath(lineText, pair.oldPath)) {
        findings.push(
          Object.freeze({
            path: relativePath,
            line: index + 1,
            oldPath: pair.oldPath,
            newPath: pair.newPath,
            repair: `read the new path ${pair.newPath}`,
          }),
        );
      }
    }
  }
  return findings;
}

export async function findMovedPathReaders(
  options: FindMovedPathReadersOptions,
): Promise<readonly TemplateUpgradeMovedPathReader[]> {
  const activeMovedPaths = activeMovedPathsFor(
    options.rows,
    OLD_RECORDED_HITS_FILES,
  );
  if (activeMovedPaths.length === 0) {
    return Object.freeze([]);
  }
  const excludedPaths = new Set(
    options.rows
      .filter(
        (row) =>
          row.ownerLabel === "template" || row.ownerLabel === "generated",
      )
      .map((row) => row.path),
  );
  const trackedOutput = runGitText(
    options.worktree,
    ["ls-files", "-z"],
    {
      code: "git_ls_files_failed",
      message: `cannot list tracked files in ${options.worktree}`,
      repair: `check git status in ${options.worktree} and rerun`,
    },
    options.env === undefined
      ? { access: "read" }
      : { env: options.env, access: "read" },
  );
  const trackedPaths = trackedOutput
    .split("\0")
    .filter((relativePath) => relativePath !== "")
    .sort(compareCodeUnits);

  const findings: TemplateUpgradeMovedPathReader[] = [];
  for (const relativePath of trackedPaths) {
    if (excludedPaths.has(relativePath) || isChangesetPath(relativePath)) {
      continue;
    }
    const text = await readTextFileForScan(
      join(options.worktree, relativePath),
    );
    if (text === undefined) {
      continue;
    }
    findings.push(
      ...scanTextForMovedPaths(relativePath, text, activeMovedPaths),
    );
  }
  return Object.freeze(findings);
}

const movedPathReaderDocs = refusalDocsUrl({
  page: "template-upgrade",
  fragment: "moved-path-reader",
});

function formatMovedPathReaderLine(
  movedPathReader: TemplateUpgradeMovedPathReader,
): RefusalLine {
  return refusalLine({
    cause: `${movedPathReader.path}:${movedPathReader.line} names ${movedPathReader.oldPath}`,
    repair: movedPathReader.repair,
    docs: movedPathReaderDocs,
  });
}

export function formatMovedPathReadersSection(
  movedPathReaders: readonly TemplateUpgradeMovedPathReader[] | undefined,
): string[] {
  if (movedPathReaders === undefined || movedPathReaders.length === 0) {
    return [];
  }
  return [
    "",
    "Moved paths still named by repository files:",
    ...movedPathReaders.map(
      (movedPathReader) => `  - ${formatMovedPathReaderLine(movedPathReader)}`,
    ),
  ];
}
