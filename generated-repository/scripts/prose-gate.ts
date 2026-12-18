import { lstatSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  type RefusalLine,
  refusalDocsUrl,
  refusalLine,
} from "./refusal-entry.ts";

const proseDocs = {
  avoid: refusalDocsUrl({ page: "check-names", fragment: "prose-avoid-word" }),
  noted: refusalDocsUrl({ page: "check-names", fragment: "prose-noted-word" }),
  stale: refusalDocsUrl({
    page: "check-names",
    fragment: "stale-recorded-hit",
  }),
} as const;

const blankChar = "\u0000";

const skippedBaseNames = new Set([
  "GLOSSARY.md",
  "GLOSSARY-MAP.md",
  "CHANGELOG.md",
]);
const skippedPrefixes = [
  ".changeset/",
  ".agents/skills/fallow/",
  ".agents/skills/fallow-setup/",
];

export type ProseFileText = { readonly path: string; readonly text: string };
export type ProseGateResult = {
  readonly refusals: RefusalLine[];
  readonly warnings: RefusalLine[];
};
type ProseTerm = {
  readonly name: string;
  readonly avoid: readonly string[];
  readonly noteAvoid: readonly string[];
  readonly source: string;
  readonly folder: string;
};
type ProseGlossary = {
  readonly terms: readonly ProseTerm[];
  readonly avoidTerms: ReadonlyMap<string, readonly string[]>;
};
type ProseHitRecord = { readonly path: string; readonly word: string };
type ScopedWord = {
  readonly word: string;
  readonly source: string;
  readonly term: string;
};

type ProseGateOptions = {
  readonly patternOf: (word: string) => RegExp;
  readonly nearestFolderOf: (path: string) => string | undefined;
  readonly formatAvoid: (source: string, terms: readonly string[]) => string;
  readonly recordedFile: string;
  readonly contentPaths?: readonly string[];
  readonly matchesContentPath?: (
    path: string,
    patterns: readonly string[],
  ) => boolean;
  readonly includeStale?: boolean;
  readonly includeWarnings?: boolean;
  readonly skipsMarkedBlock?: (path: string, name: string) => boolean;
  readonly skipsTemplateFile?: (path: string, text: string) => boolean;
};

function blankPreservingNewlines(text: string): string {
  return text.replace(/[^\r\n]/g, blankChar);
}

function blankRange(chars: string[], start: number, end: number): void {
  for (let index = start; index < end; index += 1) {
    const ch = chars[index];
    if (ch !== "\n" && ch !== "\r") chars[index] = blankChar;
  }
}

function isFenceOpen(
  line: string,
): { readonly char: string; readonly count: number } | undefined {
  const match = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
  if (match?.[1] === undefined) return undefined;
  const fence = match[1];
  if (fence.startsWith("`") && line.slice(match[0].length).includes("`"))
    return undefined;
  return { char: fence[0] ?? "`", count: fence.length };
}

function isFenceClose(
  line: string,
  fence: { readonly char: string; readonly count: number },
): boolean {
  const match = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (match?.[1] === undefined) return false;
  return match[1][0] === fence.char && match[1].length >= fence.count;
}

function stripNonFenceLine(
  plain: string,
  ending: string,
  allowIndentedCode: boolean,
): { readonly line: string; readonly nextIndented: boolean } {
  if (/^[ ]{0,3}>/.test(plain))
    return {
      line: `${blankPreservingNewlines(plain)}${ending}`,
      nextIndented: false,
    };
  if (/^[ \t]*$/.test(plain))
    return { line: `${plain}${ending}`, nextIndented: true };
  if (allowIndentedCode && /^(?: {4}|\t)/.test(plain))
    return {
      line: `${blankPreservingNewlines(plain)}${ending}`,
      nextIndented: true,
    };
  const refDef = /^([ ]{0,3}\[[^\]]+\]:)(.+)$/.exec(plain);
  if (refDef?.[1] !== undefined && refDef[2] !== undefined)
    return {
      line: `${refDef[1]}${blankPreservingNewlines(refDef[2])}${ending}`,
      nextIndented: false,
    };
  return { line: `${plain}${ending}`, nextIndented: false };
}

function stripBlockLines(text: string): string {
  const lines = text.split("\n");
  let fence: { readonly char: string; readonly count: number } | undefined;
  let allowIndentedCode = true;
  const result = lines.map((line) => {
    const plain = line.endsWith("\r") ? line.slice(0, -1) : line;
    const ending = line.endsWith("\r") ? "\r" : "";
    if (fence !== undefined) {
      if (isFenceClose(plain, fence)) fence = undefined;
      allowIndentedCode = false;
      return `${blankPreservingNewlines(plain)}${ending}`;
    }
    const opened = isFenceOpen(plain);
    if (opened !== undefined) {
      fence = opened;
      allowIndentedCode = false;
      return `${blankPreservingNewlines(plain)}${ending}`;
    }
    const stripped = stripNonFenceLine(plain, ending, allowIndentedCode);
    allowIndentedCode = stripped.nextIndented;
    return stripped.line;
  });
  return result.join("\n");
}

function findBacktickClose(
  chars: readonly string[],
  start: number,
  ticks: number,
): number {
  let index = start;
  while (index < chars.length) {
    if (chars[index] !== "`") {
      index += 1;
      continue;
    }
    let end = index;
    while (end < chars.length && chars[end] === "`") end += 1;
    if (end - index === ticks) return end;
    index = end;
  }
  return -1;
}

function blankInlineCodeSpans(chars: string[]): void {
  let index = 0;
  while (index < chars.length) {
    if (chars[index] !== "`") {
      index += 1;
      continue;
    }
    let openEnd = index;
    while (openEnd < chars.length && chars[openEnd] === "`") openEnd += 1;
    const closeEnd = findBacktickClose(chars, openEnd, openEnd - index);
    if (closeEnd === -1) {
      index = openEnd;
      continue;
    }
    blankRange(chars, index, closeEnd);
    index = closeEnd;
  }
}

function blankPatternMatches(chars: string[], pattern: RegExp): void {
  const source = chars.join("");
  for (const match of source.matchAll(pattern)) {
    blankRange(chars, match.index, match.index + match[0].length);
  }
}

function findLinkTargetEnd(
  chars: readonly string[],
  openIndex: number,
): number {
  let depth = 0;
  for (let index = openIndex; index < chars.length; index += 1) {
    const ch = chars[index];
    if (ch === "\\" && index + 1 < chars.length) {
      index += 1;
      continue;
    }
    if (ch === "\n" && chars[index + 1] === "\n") return -1;
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

function blankInlineLinkTargets(chars: string[]): void {
  for (let index = 0; index + 1 < chars.length; index += 1) {
    if (chars[index] !== "]" || chars[index + 1] !== "(") continue;
    const end = findLinkTargetEnd(chars, index + 1);
    if (end === -1) continue;
    blankRange(chars, index + 1, end);
    index = end - 1;
  }
}

function blankMarkedBlockBodies(
  text: string,
  skips: (name: string) => boolean,
): string {
  const lines = text.split("\n");
  const plain = lines.map((line) =>
    line.endsWith("\r") ? line.slice(0, -1) : line,
  );
  for (let begin = 0; begin < plain.length; begin += 1) {
    const name = /^<!-- BEGIN:(\S+) -->$/.exec(plain[begin] ?? "")?.[1];
    if (name === undefined || !skips(name)) continue;
    const end = plain.indexOf(`<!-- END:${name} -->`, begin + 1);
    if (end === -1) continue;
    for (let index = begin + 1; index < end; index += 1)
      lines[index] = blankPreservingNewlines(lines[index] ?? "");
    begin = end;
  }
  return lines.join("\n");
}

function proseTextOf(text: string, skips: (name: string) => boolean): string {
  const chars = stripBlockLines(blankMarkedBlockBodies(text, skips)).split("");
  blankInlineCodeSpans(chars);
  blankPatternMatches(chars, /<!--\s*(?:BEGIN:|END:|fallow:)[\s\S]*?-->/g);
  blankInlineLinkTargets(chars);
  blankPatternMatches(chars, /<https?:\/\/[^>\s]+>/g);
  return chars.join("");
}

const decisionRecordPath = /(?:^|\/)docs\/adr\/[^/]+\.md$/;
const frozenDecisionStatus = /^(?:accepted|superseded)\b/i;

function decisionRecordStatus(text: string): string | undefined {
  const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (frontMatter !== undefined)
    return /^status:[ \t]*["']?([^"'\r\n]*)/im.exec(frontMatter)?.[1]?.trim();
  const opening = text.split(/^## /m)[0] ?? "";
  return /^(?:\*\*)?Status(?::\*\*|\*\*:|:)[ \t]*(.*)$/im
    .exec(opening)?.[1]
    ?.trim();
}

function isFrozenDecisionRecord(path: string, text: string): boolean {
  if (!decisionRecordPath.test(path)) return false;
  return frozenDecisionStatus.test(decisionRecordStatus(text) ?? "");
}

export function isProsePath(
  path: string,
  contentPaths: readonly string[] = [],
  matchesContentPath?: (path: string, patterns: readonly string[]) => boolean,
): boolean {
  if (!path.endsWith(".md")) return false;
  if (skippedBaseNames.has(basename(path))) return false;
  if (skippedPrefixes.some((prefix) => path.startsWith(prefix))) return false;
  return !(
    contentPaths.length > 0 &&
    matchesContentPath !== undefined &&
    matchesContentPath(path, contentPaths)
  );
}

function plainEntries(
  value: unknown,
  allowed: ReadonlySet<string>,
  fail: () => never,
): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return fail();
  const own = new Map<string, unknown>(Object.entries(value));
  if ([...own.keys()].some((k) => !allowed.has(k))) return fail();
  return own;
}

function proseListEntries(file: string, text: string) {
  const fail = (): never => {
    throw new Error(
      `${file} is not { "hits": [{ path, word, reason, approved? }] }, so the recorded lists check cannot read it. Repair: restore that shape, then run bun run check:names --against <base> again.`,
    );
  };
  const top = plainEntries(JSON.parse(text), new Set(["about", "hits"]), fail);
  const entries = top.get("hits");
  if (!Array.isArray(entries)) return fail();
  const allowed = new Set(["path", "word", "reason", "approved"]);
  return entries.map((entry: unknown) => {
    const own = plainEntries(entry, allowed, fail);
    const approved = own.get("approved");
    if (approved !== undefined && typeof approved !== "string") return fail();
    const path = own.get("path");
    const word = own.get("word");
    return {
      identity: JSON.stringify([path, word]),
      label: `a recorded prose hit for "${String(word)}" in ${String(path)}`,
      size: 1,
      approved: approved?.trim() || undefined,
      ...(typeof path === "string" && path !== "" ? { path } : {}),
      ...(typeof word === "string" && word !== "" ? { word } : {}),
    };
  });
}

export const proseVocabularyList = {
  file: "recorded-hits/prose-vocabulary.json",
  gate: "the prose gate",
  repair: "reword the prose with the preferred glossary term",
  entries: proseListEntries,
};

export function workingProseFiles(
  root: string,
  paths: readonly string[],
): ProseFileText[] {
  return paths.flatMap((path) =>
    isProsePath(path) &&
    lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true
      ? [{ path, text: readFileSync(join(root, path), "utf8") }]
      : [],
  );
}

function lineNumberAt(text: string, offset: number): number {
  return text.slice(0, offset).split("\n").length;
}

function normalizePhrase(phrase: string): string {
  return phrase
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function termsForAvoidWord(
  word: string,
  fallbackTerm: string,
  avoidTerms: ReadonlyMap<string, readonly string[]>,
): readonly string[] {
  const listed = avoidTerms.get(normalizePhrase(word));
  if (listed === undefined || listed.length === 0) return [fallbackTerm];
  return listed.includes(fallbackTerm) ? listed : [fallbackTerm, ...listed];
}

function maskPreferredTerms(
  text: string,
  termNames: readonly string[],
  patternOf: (word: string) => RegExp,
): string {
  const chars = text.split("");
  const sorted = [...new Set(termNames)].sort(
    (one, other) => other.length - one.length,
  );
  for (const name of sorted) {
    blankPatternMatches(chars, new RegExp(patternOf(name).source, "giu"));
  }
  return chars.join("");
}

function collectScopedWords(
  glossary: ProseGlossary,
  nearest: string | undefined,
): {
  readonly bare: Map<string, ScopedWord>;
  readonly noted: Map<string, ScopedWord>;
} {
  const bare = new Map<string, ScopedWord>();
  const noted = new Map<string, ScopedWord>();
  for (const term of glossary.terms) {
    if (term.folder !== "" && term.folder !== nearest) continue;
    for (const word of term.avoid) {
      const key = normalizePhrase(word);
      if (!bare.has(key))
        bare.set(key, { word, source: term.source, term: term.name });
    }
    for (const word of term.noteAvoid) {
      const key = normalizePhrase(word);
      if (!noted.has(key))
        noted.set(key, { word, source: term.source, term: term.name });
    }
  }
  return { bare, noted };
}

function scanBareWords(
  path: string,
  stripped: string,
  bare: ReadonlyMap<string, ScopedWord>,
  glossary: ProseGlossary,
  recordedKeys: ReadonlySet<string>,
  matchedRecorded: Set<string>,
  options: ProseGateOptions,
): RefusalLine[] {
  const found: RefusalLine[] = [];
  for (const { word, source, term } of bare.values()) {
    const global = new RegExp(options.patternOf(word).source, "giu");
    const terms = termsForAvoidWord(word, term, glossary.avoidTerms);
    const [causePart = "", repairPart] = options
      .formatAvoid(source, terms)
      .split(/Repair:\s+/);
    const repair =
      repairPart?.trim() ??
      `Look in the glossary first; replace it with ${terms.map((t) => `"${t}"`).join(", ")}`;
    for (const match of stripped.matchAll(global)) {
      const key = `${path}\u0000${word}`;
      if (recordedKeys.has(key)) {
        matchedRecorded.add(key);
        continue;
      }
      const line = lineNumberAt(stripped, match.index);
      found.push(
        refusalLine({
          cause: `${path}:${line} uses "${word}"${causePart.trimEnd()}`,
          repair,
          docs: proseDocs.avoid,
        }),
      );
    }
  }
  return found;
}

function scanNotedWords(
  path: string,
  stripped: string,
  scoped: ReturnType<typeof collectScopedWords>,
  glossary: ProseGlossary,
  preferred: {
    readonly names: readonly string[];
    readonly set: ReadonlySet<string>;
  },
  patternOf: (word: string) => RegExp,
): RefusalLine[] {
  if (scoped.noted.size === 0) return [];
  const masked = maskPreferredTerms(stripped, preferred.names, patternOf);
  const found: RefusalLine[] = [];
  for (const [key, { word, source, term }] of scoped.noted) {
    if (scoped.bare.has(key) || preferred.set.has(key)) continue;
    const global = new RegExp(patternOf(word).source, "giu");
    const listed = termsForAvoidWord(word, term, glossary.avoidTerms)
      .map((name) => `"${name}"`)
      .join(", ");
    for (const match of masked.matchAll(global)) {
      const line = lineNumberAt(masked, match.index);
      found.push(
        refusalLine({
          cause: `${path}:${line} warning: uses "${word}", which ${source} notes under Avoid for ${listed}`,
          repair: `Look in the glossary first; if you mean ${listed}, use that term instead`,
          docs: proseDocs.noted,
        }),
      );
    }
  }
  return found;
}

export function proseProblemsIn(
  files: readonly ProseFileText[],
  glossary: ProseGlossary,
  recorded: readonly ProseHitRecord[],
  options: ProseGateOptions,
): ProseGateResult {
  const refusals: RefusalLine[] = [];
  const warnings: RefusalLine[] = [];
  const matched = new Set<string>();
  const recordedKeys = new Set(
    recorded.map(({ path, word }) => `${path}\u0000${word}`),
  );
  const names = glossary.terms.map(({ name }) => name);
  const preferred = { names, set: new Set(names.map(normalizePhrase)) };
  const contentPaths = options.contentPaths ?? [];
  const unjudgedFiles = new Set<string>();
  for (const { path, text } of files) {
    if (!isProsePath(path, contentPaths, options.matchesContentPath)) continue;
    if (
      isFrozenDecisionRecord(path, text) ||
      (options.skipsTemplateFile?.(path, text) ?? false)
    ) {
      unjudgedFiles.add(path);
      continue;
    }
    const stripped = proseTextOf(
      text,
      (name) => options.skipsMarkedBlock?.(path, name) ?? false,
    );
    const scoped = collectScopedWords(glossary, options.nearestFolderOf(path));
    refusals.push(
      ...scanBareWords(
        path,
        stripped,
        scoped.bare,
        glossary,
        recordedKeys,
        matched,
        options,
      ),
    );
    if (options.includeWarnings === true)
      warnings.push(
        ...scanNotedWords(
          path,
          stripped,
          scoped,
          glossary,
          preferred,
          options.patternOf,
        ),
      );
  }
  if (options.includeStale === true)
    for (const { path, word } of recorded)
      if (!matched.has(`${path}\u0000${word}`) && !unjudgedFiles.has(path))
        refusals.push(
          refusalLine({
            cause: `${options.recordedFile} records "${word}" in ${path}, which no longer occurs`,
            repair: "remove the recorded hit",
            docs: proseDocs.stale,
          }),
        );
  return { refusals, warnings };
}
