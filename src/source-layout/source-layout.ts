import { basename } from "node:path";

export interface GitCommandOutput {
  readonly exitCode: number;
  readonly signalCode: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type GitCommandRunner = (
  root: string,
  args: readonly string[],
) => GitCommandOutput;

export type PathsNamingResult =
  | {
      readonly kind: "ok";
      readonly needle: string;
      readonly paths: readonly string[];
    }
  | {
      readonly kind: "git-failed";
      readonly detail: string;
    };

export interface MoveChangedLine {
  readonly file: string;
  readonly line: string;
}

export type MoveUnchangedResult =
  | {
      readonly kind: "unchanged";
      readonly mergeBase: string;
    }
  | {
      readonly kind: "changed";
      readonly mergeBase: string;
      readonly findings: readonly MoveChangedLine[];
    }
  | {
      readonly kind: "git-failed";
      readonly detail: string;
    };

const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const importOrFromLine =
  /^\s*(?:import\b|(?:\}\s*)?from\s+["'])|\bfrom\s+["'][^"']+["'];?\s*$/;
const importSpecifierLine = /^\s*(?:type\s+)?[\w$]+(?:\s+as\s+[\w$]+)?,?\s*$/;

function isImportBlockOpen(content: string): boolean {
  return (
    /^\s*import\b/.test(content) &&
    content.includes("{") &&
    !content.includes("}")
  );
}

function defaultGitRunner(
  root: string,
  args: readonly string[],
): GitCommandOutput {
  const result = Bun.spawnSync(["git", "-C", root, ...args], {
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode,
    signalCode:
      result.signalCode === undefined ? null : String(result.signalCode),
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function failureDetail(output: GitCommandOutput, fallback: string): string {
  if (output.signalCode !== null) return `signal ${output.signalCode}`;
  const trimmed = output.stderr.trim();
  return trimmed.length > 0 ? trimmed : `${fallback} (exit ${output.exitCode})`;
}

export function findPathsNaming(
  root: string,
  rawTarget: string,
  runGit: GitCommandRunner = defaultGitRunner,
): PathsNamingResult {
  const normalized = rawTarget.replace(/^\.\//, "");
  const name = basename(normalized);
  const patterns =
    name.length > 0 && name !== normalized
      ? ["-e", normalized, "-e", name]
      : ["-e", normalized];
  const output = runGit(root, [
    "grep",
    "--fixed-strings",
    "--files-with-matches",
    "-z",
    ...patterns,
  ]);
  if (output.signalCode !== null || output.exitCode > 1) {
    return {
      kind: "git-failed",
      detail: failureDetail(output, "git grep failed"),
    };
  }
  const paths =
    output.exitCode === 1
      ? []
      : [
          ...new Set(
            output.stdout.split("\0").filter((entry) => entry.length > 0),
          ),
        ].toSorted(byCodeUnit);
  return { kind: "ok", needle: normalized, paths };
}

function parseDiffHeaderPath(line: string, prefix: string): string | undefined {
  if (!line.startsWith(prefix)) return undefined;
  const raw = line.slice(prefix.length);
  return raw === "/dev/null" ? undefined : raw;
}

interface DiffScanState {
  currentFile: string;
  removedFile: string;
  inHeader: boolean;
  inAddedImport: boolean;
  inRemovedImport: boolean;
}

function resetImportState(state: DiffScanState): void {
  state.inAddedImport = false;
  state.inRemovedImport = false;
}

function consumeDiffHeader(rawLine: string, state: DiffScanState): boolean {
  if (rawLine.startsWith("diff --git ")) {
    state.currentFile = "";
    state.removedFile = "";
    state.inHeader = true;
    resetImportState(state);
    return true;
  }
  if (rawLine.startsWith("@@")) {
    state.inHeader = false;
    resetImportState(state);
    return true;
  }
  if (state.inHeader) {
    const oldPath = parseDiffHeaderPath(rawLine, "--- a/");
    if (oldPath !== undefined) {
      state.removedFile = oldPath;
      return true;
    }
    const newPath = parseDiffHeaderPath(rawLine, "+++ b/");
    if (newPath !== undefined) {
      state.currentFile = newPath;
      return true;
    }
    if (rawLine.startsWith("---") || rawLine.startsWith("+++")) {
      resetImportState(state);
    }
    return true;
  }
  if (rawLine.startsWith("\\")) {
    resetImportState(state);
    return true;
  }
  return false;
}

function consumeImportDiffLine(
  isAdded: boolean,
  content: string,
  state: DiffScanState,
): boolean {
  const key = isAdded ? "inAddedImport" : "inRemovedImport";
  if (importOrFromLine.test(content)) {
    state[key] = isImportBlockOpen(content);
    return true;
  }
  if (state[key] && importSpecifierLine.test(content)) return true;
  state[key] = false;
  return false;
}

export function parseMoveDiffFindings(
  diffText: string,
): readonly MoveChangedLine[] {
  const findings: MoveChangedLine[] = [];
  const state: DiffScanState = {
    currentFile: "",
    removedFile: "",
    inHeader: true,
    inAddedImport: false,
    inRemovedImport: false,
  };
  for (const rawLine of diffText.split("\n")) {
    if (consumeDiffHeader(rawLine, state)) continue;
    const isAdded = rawLine.startsWith("+");
    if (!isAdded && !rawLine.startsWith("-")) continue;
    if (consumeImportDiffLine(isAdded, rawLine.slice(1), state)) continue;
    findings.push({
      file: state.currentFile || state.removedFile,
      line: rawLine,
    });
  }
  return findings;
}

type SrcRenamesResult =
  | {
      readonly kind: "ok";
      readonly renames: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: "git-failed";
      readonly detail: string;
    };

function readSrcRenames(
  root: string,
  mergeBase: string,
  runGit: GitCommandRunner,
): SrcRenamesResult {
  const result = runGit(root, [
    "diff",
    "--find-renames",
    "--diff-filter=R",
    "--name-status",
    "--no-ext-diff",
    "-z",
    mergeBase,
    "--",
    "src",
  ]);
  if (result.signalCode !== null || result.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(result, `git diff ${mergeBase} -- src failed`),
    };
  }
  const fields = result.stdout.split("\0");
  if (fields.at(-1) === "") fields.pop();
  const renames = new Map<string, string>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const status = fields[i];
    const oldPath = fields[i + 1];
    const newPath = fields[i + 2];
    if (status?.startsWith("R") && oldPath && newPath)
      renames.set(oldPath, newPath);
  }
  return { kind: "ok", renames };
}

function applyRenames(
  text: string,
  renames: ReadonlyMap<string, string>,
): string {
  let updated = text;
  for (const [oldPath, newPath] of renames)
    updated = updated.replaceAll(oldPath, newPath);
  return updated;
}

function takeBlock(
  findings: readonly MoveChangedLine[],
  start: number,
  file: string,
  prefix: "-" | "+",
): number {
  let end = start;
  while (
    end < findings.length &&
    findings[end]?.file === file &&
    findings[end]?.line.startsWith(prefix)
  ) {
    end += 1;
  }
  return end;
}

function blockMatchesRenames(
  removed: readonly MoveChangedLine[],
  added: readonly MoveChangedLine[],
  renames: ReadonlyMap<string, string>,
): boolean {
  if (removed.length === 0 || removed.length !== added.length) return false;
  return removed.every(
    (item, index) =>
      applyRenames(item.line.slice(1), renames) === added[index]?.line.slice(1),
  );
}

function dropPurePathRenameBlocks(
  findings: readonly MoveChangedLine[],
  renames: ReadonlyMap<string, string>,
): readonly MoveChangedLine[] {
  if (renames.size === 0 || findings.length === 0) return findings;
  const remaining: MoveChangedLine[] = [];
  let index = 0;
  while (index < findings.length) {
    const current = findings[index];
    if (current === undefined) break;
    if (!current.line.startsWith("-")) {
      remaining.push(current);
      index += 1;
      continue;
    }
    const remEnd = takeBlock(findings, index, current.file, "-");
    const addEnd = takeBlock(findings, remEnd, current.file, "+");
    const removed = findings.slice(index, remEnd);
    const added = findings.slice(remEnd, addEnd);
    if (!blockMatchesRenames(removed, added, renames)) {
      remaining.push(...removed, ...added);
    }
    index = addEnd;
  }
  return remaining;
}

export function checkMoveUnchanged(
  root: string,
  base: string,
  runGit: GitCommandRunner = defaultGitRunner,
): MoveUnchangedResult {
  const baseResult = runGit(root, ["merge-base", base, "HEAD"]);
  if (baseResult.signalCode !== null || baseResult.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(baseResult, `git merge-base ${base} HEAD failed`),
    };
  }
  const mergeBase = baseResult.stdout.trim();
  const diffResult = runGit(root, [
    "diff",
    "--find-renames",
    "--unified=0",
    "--no-color",
    "--no-ext-diff",
    mergeBase,
    "--",
    "tests",
    ":(exclude)tests/planted-faults/patches",
    ":(exclude)tests/planted-faults/fault-records",
  ]);
  if (diffResult.signalCode !== null || diffResult.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(
        diffResult,
        `git diff ${mergeBase} -- tests failed`,
      ),
    };
  }
  const renamesResult = readSrcRenames(root, mergeBase, runGit);
  if (renamesResult.kind === "git-failed") return renamesResult;
  const findings = dropPurePathRenameBlocks(
    parseMoveDiffFindings(diffResult.stdout),
    renamesResult.renames,
  );
  if (findings.length > 0) {
    return { kind: "changed", mergeBase, findings };
  }
  return { kind: "unchanged", mergeBase };
}
