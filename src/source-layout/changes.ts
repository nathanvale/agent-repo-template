export interface MoveChangedLine {
  readonly file: string;
  readonly line: string;
}

export interface DiffFinding extends MoveChangedLine {
  readonly block: number;
}

export type SrcRenamesResult =
  | {
      readonly kind: "ok";
      readonly renames: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: "git-failed";
      readonly detail: string;
    };

const specifier = "(?:type\\s+)?[\\w$]+(?:\\s+as\\s+[\\w$]+)?";
const specifierList = `\\{\\s*(?:${specifier}(?:\\s*,\\s*${specifier})*\\s*,?)?\\s*\\}`;
const importClause = `(?:[\\w$]+(?:\\s*,\\s*(?:\\*\\s+as\\s+[\\w$]+|${specifierList}))?|\\*\\s+as\\s+[\\w$]+|${specifierList})`;
const exportClause = `(?:\\*(?:\\s+as\\s+[\\w$]+)?|${specifierList})`;
const modulePath = `["'][^"']+["']`;

const staticImportFromLine = new RegExp(
  `^\\s*import\\s+(?:type\\s+)?${importClause}\\s+from\\s+${modulePath}\\s*;?\\s*$`,
);
const staticSideEffectImportLine = new RegExp(
  `^\\s*import\\s+${modulePath}\\s*;?\\s*$`,
);
const staticExportFromLine = new RegExp(
  `^\\s*export\\s+(?:type\\s+)?${exportClause}\\s+from\\s+${modulePath}\\s*;?\\s*$`,
);
const staticImportBlockOpen = new RegExp(
  `^\\s*(?:import|export)\\s+(?:type\\s+)?(?:[\\w$]+\\s*,\\s*)?\\{(?:\\s*${specifier}\\s*,?)*\\s*$`,
);
const staticImportBlockClose = new RegExp(
  `^\\s*(?:\\}\\s*)?from\\s+${modulePath}\\s*;?\\s*$`,
);
const importSpecifierLine = new RegExp(`^\\s*${specifier},?\\s*$`);

const diffGitHeader = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/;
const binaryFilesLine =
  /^Binary files (?:a\/(.+)|\/dev\/null) and (?:b\/(.+)|\/dev\/null) differ$/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function escapeVariants(value: string): readonly string[] {
  const regex = escapeRegex(value);
  const slashRegex = regex.replaceAll("/", "\\/");
  return [
    slashRegex.replaceAll("\\", "\\\\"),
    regex.replaceAll("\\", "\\\\"),
    slashRegex,
    regex,
    value,
  ];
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
  block: number;
  lastSign: "-" | "+" | null;
}

function resetImportState(state: DiffScanState): void {
  state.inAddedImport = false;
  state.inRemovedImport = false;
}

function breakBlock(state: DiffScanState): void {
  state.block += 1;
  state.lastSign = null;
}

function consumeBinaryHeader(
  rawLine: string,
  state: DiffScanState,
  findings: DiffFinding[],
): boolean {
  const binaryMatch = binaryFilesLine.exec(rawLine);
  if (binaryMatch !== null) {
    const file =
      binaryMatch[2] ??
      binaryMatch[1] ??
      (state.currentFile || state.removedFile);
    breakBlock(state);
    findings.push({ file, line: rawLine, block: state.block });
    return true;
  }
  if (rawLine === "GIT binary patch") {
    breakBlock(state);
    findings.push({
      file: state.currentFile || state.removedFile,
      line: rawLine,
      block: state.block,
    });
    return true;
  }
  return false;
}

function consumeHeaderMetadata(
  rawLine: string,
  state: DiffScanState,
  findings: DiffFinding[],
): void {
  if (consumeBinaryHeader(rawLine, state, findings)) return;
  const oldPath = parseDiffHeaderPath(rawLine, "--- a/");
  if (oldPath !== undefined) {
    state.removedFile = oldPath;
    return;
  }
  const newPath = parseDiffHeaderPath(rawLine, "+++ b/");
  if (newPath !== undefined) {
    state.currentFile = newPath;
    return;
  }
  if (rawLine.startsWith("---") || rawLine.startsWith("+++")) {
    resetImportState(state);
  }
}

function consumeDiffHeader(
  rawLine: string,
  state: DiffScanState,
  findings: DiffFinding[],
): boolean {
  if (rawLine.startsWith("diff --git ")) {
    const match = diffGitHeader.exec(rawLine);
    state.removedFile = match?.[1] ?? "";
    state.currentFile = match?.[2] ?? "";
    state.inHeader = true;
    resetImportState(state);
    breakBlock(state);
    return true;
  }
  if (rawLine.startsWith("@@")) {
    state.inHeader = false;
    resetImportState(state);
    breakBlock(state);
    return true;
  }
  if (state.inHeader) {
    consumeHeaderMetadata(rawLine, state, findings);
    return true;
  }
  if (rawLine.startsWith("\\")) {
    resetImportState(state);
    breakBlock(state);
    return true;
  }
  return false;
}

function isSingleLineStaticImportOrExport(content: string): boolean {
  return (
    staticImportFromLine.test(content) ||
    staticSideEffectImportLine.test(content) ||
    staticExportFromLine.test(content)
  );
}

function consumeImportDiffLine(
  isAdded: boolean,
  content: string,
  state: DiffScanState,
): boolean {
  const key = isAdded ? "inAddedImport" : "inRemovedImport";
  if (isSingleLineStaticImportOrExport(content)) {
    state[key] = false;
    return true;
  }
  if (staticImportBlockOpen.test(content)) {
    state[key] = true;
    return true;
  }
  if (staticImportBlockClose.test(content)) {
    state[key] = false;
    return true;
  }
  if (state[key] && importSpecifierLine.test(content)) return true;
  state[key] = false;
  return false;
}

function importCandidateLine(file: string, rawLine: string): string {
  const diffBody = rawLine.slice(1);
  if (
    file.endsWith(".patch") &&
    (diffBody.startsWith("-") || diffBody.startsWith("+"))
  ) {
    return diffBody.slice(1);
  }
  return diffBody;
}

export function parseMoveDiffEntries(diffText: string): readonly DiffFinding[] {
  const findings: DiffFinding[] = [];
  const state: DiffScanState = {
    currentFile: "",
    removedFile: "",
    inHeader: true,
    inAddedImport: false,
    inRemovedImport: false,
    block: 0,
    lastSign: null,
  };
  for (const rawLine of diffText.split("\n")) {
    if (consumeDiffHeader(rawLine, state, findings)) continue;
    const isAdded = rawLine.startsWith("+");
    if (!isAdded && !rawLine.startsWith("-")) {
      breakBlock(state);
      continue;
    }
    if (
      consumeImportDiffLine(
        isAdded,
        importCandidateLine(state.currentFile, rawLine),
        state,
      )
    ) {
      breakBlock(state);
      continue;
    }
    const sign: "-" | "+" = isAdded ? "+" : "-";
    if (sign === "-" && state.lastSign === "+") state.block += 1;
    state.lastSign = sign;
    findings.push({
      file: state.currentFile || state.removedFile,
      line: rawLine,
      block: state.block,
    });
  }
  return findings;
}

export function parseMoveDiffFindings(
  diffText: string,
): readonly MoveChangedLine[] {
  return parseMoveDiffEntries(diffText).map(({ file, line }) => ({
    file,
    line,
  }));
}

export function parseRenamesOutput(stdout: string): SrcRenamesResult {
  if (stdout.length === 0) return { kind: "ok", renames: new Map() };
  if (!stdout.endsWith("\0")) {
    return {
      kind: "git-failed",
      detail:
        "Malformed git diff -z --name-status output: missing trailing NUL byte.",
    };
  }
  const fields = stdout.slice(0, -1).split("\0");
  if (fields.length % 3 !== 0) {
    return {
      kind: "git-failed",
      detail: `Malformed git diff -z --name-status output: expected multiples of 3 fields, got ${fields.length}.`,
    };
  }
  const renames = new Map<string, string>();
  for (let i = 0; i < fields.length; i += 3) {
    const status = fields[i];
    const oldPath = fields[i + 1];
    const newPath = fields[i + 2];
    if (
      status === undefined ||
      !/^R\d*$/.test(status) ||
      !oldPath ||
      !newPath
    ) {
      return {
        kind: "git-failed",
        detail: `Malformed git diff -z --name-status rename record at field ${i}.`,
      };
    }
    renames.set(oldPath, newPath);
  }
  return { kind: "ok", renames };
}

function applyRenames(
  text: string,
  renames: ReadonlyMap<string, string>,
): string {
  let updated = text;
  for (const [oldPath, newPath] of renames) {
    const oldForms = escapeVariants(oldPath);
    const newForms = escapeVariants(newPath);
    for (let index = 0; index < oldForms.length; index += 1) {
      const oldForm = oldForms[index];
      const newForm = newForms[index];
      if (oldForm !== undefined && newForm !== undefined) {
        updated = updated.replaceAll(oldForm, newForm);
      }
    }
  }
  return updated;
}

function takeBlock(
  findings: readonly DiffFinding[],
  start: number,
  file: string,
  block: number,
  prefix: "-" | "+",
): number {
  let end = start;
  while (
    end < findings.length &&
    findings[end]?.file === file &&
    findings[end]?.block === block &&
    findings[end]?.line.startsWith(prefix)
  ) {
    end += 1;
  }
  return end;
}

function normalizeFormattedBlock(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/([([{])\s+/g, "$1")
    .replace(/,?\s*([)\]}])/g, "$1")
    .trim();
}

function blockMatchesRenames(
  removed: readonly DiffFinding[],
  added: readonly DiffFinding[],
  renames: ReadonlyMap<string, string>,
): boolean {
  if (removed.length === 0 || added.length === 0) return false;
  if (removed.length === added.length) {
    const exactMatch = removed.every((item, index) => {
      const oldContent = item.line.slice(1);
      const newContent = added[index]?.line.slice(1);
      return (
        oldContent !== newContent &&
        applyRenames(oldContent, renames) === newContent
      );
    });
    if (exactMatch) return true;
  }
  const oldJoined = removed.map((item) => item.line.slice(1)).join("\n");
  const newJoined = added.map((item) => item.line.slice(1)).join("\n");
  const renamed = applyRenames(oldJoined, renames);
  return (
    renamed !== oldJoined &&
    normalizeFormattedBlock(renamed) === normalizeFormattedBlock(newJoined)
  );
}

export function dropPurePathRenameBlocks(
  findings: readonly DiffFinding[],
  renames: ReadonlyMap<string, string>,
): readonly MoveChangedLine[] {
  if (renames.size === 0 || findings.length === 0) {
    return findings.map(({ file, line }) => ({ file, line }));
  }
  const remaining: MoveChangedLine[] = [];
  let index = 0;
  while (index < findings.length) {
    const current = findings[index];
    if (current === undefined) break;
    if (!current.line.startsWith("-")) {
      remaining.push({ file: current.file, line: current.line });
      index += 1;
      continue;
    }
    const remEnd = takeBlock(findings, index, current.file, current.block, "-");
    const addEnd = takeBlock(
      findings,
      remEnd,
      current.file,
      current.block,
      "+",
    );
    const removed = findings.slice(index, remEnd);
    const added = findings.slice(remEnd, addEnd);
    if (!blockMatchesRenames(removed, added, renames)) {
      for (const item of [...removed, ...added]) {
        remaining.push({ file: item.file, line: item.line });
      }
    }
    index = addEnd;
  }
  return remaining;
}
