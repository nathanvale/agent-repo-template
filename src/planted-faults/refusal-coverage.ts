import { basename } from "node:path";
import { PATH_MAP } from "../shared/recipe.ts";

export type RefusalWithoutFault = {
  readonly file: string;
  readonly line: number;
};

type AddedLine = { readonly line: number; readonly text: string };

type BranchDiff = {
  readonly added: ReadonlyMap<string, readonly AddedLine[]>;
  readonly removed: ReadonlySet<string>;
};

const refusalRoots = /^(?:src|scripts|generated-repository)\//;
const codeFile = /\.(?:[cm]?[jt]s|tsx|sh)$/;
const testFile = /\.test\.|\/tests?\/|\/__tests__\/|\/fixtures?\//;
const repairText = /(?<!\w)Repair:/g;
const repairWord = /(?<!\w)Repair:/;
const copyRoot = "generated-repository/";

function isRefusalSource(path: string): boolean {
  return refusalRoots.test(path) && codeFile.test(path) && !testFile.test(path);
}

function addedFileOf(header: string): string | undefined {
  const file = header.startsWith("+++ b/") ? header.slice(6) : undefined;
  return file !== undefined && isRefusalSource(file) ? file : undefined;
}

function branchDiffOf(diff: string): BranchDiff {
  const added = new Map<string, AddedLine[]>();
  const removed = new Set<string>();
  let file: string | undefined;
  let line = 0;
  for (const raw of diff.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(raw);
    if (raw.startsWith("+++ ")) file = addedFileOf(raw);
    else if (hunk !== null) line = Number(hunk[1]);
    else if (raw.startsWith("-") && !raw.startsWith("--- "))
      removed.add(raw.slice(1).trim());
    else if (raw.startsWith("+")) {
      if (file !== undefined)
        added.set(file, [
          ...(added.get(file) ?? []),
          { line, text: raw.slice(1) },
        ]);
      line += 1;
    }
  }
  return { added, removed };
}

type TypeScript = typeof import("typescript");

function literalKindsOf(ts: TypeScript): ReadonlySet<number> {
  return new Set([
    ts.SyntaxKind.StringLiteral,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral,
    ts.SyntaxKind.TemplateHead,
    ts.SyntaxKind.TemplateMiddle,
    ts.SyntaxKind.TemplateTail,
  ]);
}

function scriptKindOf(ts: TypeScript, path: string) {
  if (path.endsWith(".tsx")) return ts.ScriptKind.TSX;
  return /\.[cm]?js$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

function repairLinesIn(
  ts: TypeScript,
  path: string,
  text: string,
): ReadonlySet<number> {
  const lines = new Set<number>();
  if (path.endsWith(".sh")) {
    for (const [index, line] of text.split("\n").entries())
      if (repairWord.test(line)) lines.add(index + 1);
    return lines;
  }
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKindOf(ts, path),
  );
  const literalKinds = literalKindsOf(ts);
  const visit = (node: import("typescript").Node): void => {
    if (literalKinds.has(node.kind)) {
      const start = node.getStart(source);
      for (const found of text.slice(start, node.end).matchAll(repairText))
        lines.add(
          source.getLineAndCharacterOfPosition(start + found.index).line + 1,
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

const renamedSources: ReadonlyMap<string, readonly string[]> = [
  ...PATH_MAP,
].reduce((names, [source, copy]) => {
  const name = basename(copy);
  return names.set(name, [...(names.get(name) ?? []), basename(source)]);
}, new Map<string, readonly string[]>());

function isFaulted(file: string, faulted: ReadonlySet<string>): boolean {
  if (faulted.has(file)) return true;
  if (!file.startsWith(copyRoot)) return false;
  const name = basename(file);
  const sourceNames = new Set([name, ...(renamedSources.get(name) ?? [])]);
  return [...faulted].some(
    (path) => path !== file && sourceNames.has(basename(path)),
  );
}

export async function refusalsWithoutFaultIn(params: {
  readonly diff: string;
  readonly read: (path: string) => string | undefined;
  readonly faulted: () => ReadonlySet<string>;
}): Promise<readonly RefusalWithoutFault[]> {
  const { added, removed } = branchDiffOf(params.diff);
  const candidatesByFile = [...added].flatMap(([file, lines]) => {
    const candidates = lines.filter(
      ({ text }) => repairWord.test(text) && !removed.has(text.trim()),
    );
    return candidates.length === 0 ? [] : [{ file, candidates }];
  });
  if (candidatesByFile.length === 0) return [];
  const ts = (await import("typescript")).default;
  const refusals = candidatesByFile.flatMap(({ file, candidates }) => {
    const repairLines = repairLinesIn(ts, file, params.read(file) ?? "");
    return candidates
      .filter(({ line }) => repairLines.has(line))
      .map(({ line }) => ({ file, line }));
  });
  if (refusals.length === 0) return refusals;
  const faulted = params.faulted();
  return refusals.filter(({ file }) => !isFaulted(file, faulted));
}
