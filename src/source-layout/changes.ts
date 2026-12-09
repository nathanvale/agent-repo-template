export interface MoveChangedLine {
  readonly file: string;
  readonly line: string;
}

export interface DiffFinding extends MoveChangedLine {
  readonly baseFile: string;
  readonly block: number;
}

export interface RefusedBlock {
  readonly kind: "renamed-path" | "other-edit";
  readonly file: string;
  readonly baseFile: string;
  readonly lines: readonly MoveChangedLine[];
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
const dynamicImportSpecifier =
  "(?:\"[^\"]*\"|'[^']*'|`[^`$]*(?:\\$(?!\\{)[^`$]*)*`)";
const dynamicImportLine = new RegExp(
  `^\\s*(?:await\\s+)?import\\(${dynamicImportSpecifier}\\)[,;]?\\s*$`,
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
    findings.push({
      file,
      baseFile: state.removedFile || file,
      line: rawLine,
      block: state.block,
    });
    return true;
  }
  if (rawLine === "GIT binary patch") {
    breakBlock(state);
    findings.push({
      file: state.currentFile || state.removedFile,
      baseFile: state.removedFile || state.currentFile,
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

function isSingleLineImportOrExport(content: string): boolean {
  return (
    staticImportFromLine.test(content) ||
    staticSideEffectImportLine.test(content) ||
    staticExportFromLine.test(content) ||
    dynamicImportLine.test(content)
  );
}

function consumeImportDiffLine(
  isAdded: boolean,
  content: string,
  state: DiffScanState,
): boolean {
  const key = isAdded ? "inAddedImport" : "inRemovedImport";
  if (isSingleLineImportOrExport(content)) {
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
      baseFile: state.removedFile || state.currentFile,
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

export function applyRenames(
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

export function withoutImportLines(text: string): string {
  const state: DiffScanState = {
    currentFile: "",
    removedFile: "",
    inHeader: false,
    inAddedImport: false,
    inRemovedImport: false,
    block: 0,
    lastSign: null,
  };
  return text
    .split("\n")
    .filter((line) => !consumeImportDiffLine(true, line, state))
    .join("\n");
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

function contentOf(findings: readonly DiffFinding[]): readonly string[] {
  return findings.map((item) => item.line.slice(1));
}

function blockMatchesRenames(
  removed: readonly string[],
  added: readonly string[],
  renames: ReadonlyMap<string, string>,
): boolean {
  return (
    removed.length > 0 &&
    removed.length === added.length &&
    removed.every(
      (oldContent, index) =>
        oldContent !== added[index] &&
        applyRenames(oldContent, renames) === added[index],
    )
  );
}

function refusedBlock(
  removed: readonly DiffFinding[],
  added: readonly DiffFinding[],
  renames: ReadonlyMap<string, string>,
): RefusedBlock | undefined {
  const first = removed[0] ?? added[0];
  if (first === undefined) return undefined;
  const oldContent = contentOf(removed);
  if (blockMatchesRenames(oldContent, contentOf(added), renames)) {
    return undefined;
  }
  const oldJoined = oldContent.join("\n");
  return {
    kind:
      added.length > 0 && applyRenames(oldJoined, renames) !== oldJoined
        ? "renamed-path"
        : "other-edit",
    file: first.file,
    baseFile: first.baseFile,
    lines: [...removed, ...added].map(({ file, line }) => ({ file, line })),
  };
}

export function refusePathRenameBlocks(
  findings: readonly DiffFinding[],
  renames: ReadonlyMap<string, string>,
): readonly RefusedBlock[] {
  const refused: RefusedBlock[] = [];
  let index = 0;
  while (index < findings.length) {
    const current = findings[index];
    if (current === undefined) break;
    const remEnd = current.line.startsWith("-")
      ? takeBlock(findings, index, current.file, current.block, "-")
      : index;
    const addEnd = current.line.startsWith("-")
      ? takeBlock(findings, remEnd, current.file, current.block, "+")
      : index + 1;
    const block = refusedBlock(
      findings.slice(index, remEnd),
      findings.slice(remEnd, addEnd),
      renames,
    );
    if (block !== undefined) refused.push(block);
    index = addEnd;
  }
  return refused;
}
