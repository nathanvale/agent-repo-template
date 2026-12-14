import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitMergeFile } from "../git.ts";
import { asRecord } from "../recorded-hits/growth.ts";

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type BunfigPreloadMergeResult =
  | { readonly kind: "merged"; readonly text: string }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "refused";
      readonly reason: string;
      readonly repair: string;
    };

type BunfigPreloadOptions = {
  readonly oursText: string;
  readonly oldText: string;
  readonly newText: string;
};

type ParsedPreloads =
  | { readonly ok: true; readonly entries: readonly string[] }
  | { readonly ok: false; readonly reason: string; readonly repair: string };

function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}

function parseTomlDocument(
  label: string,
  text: string,
):
  | { readonly ok: true; readonly root: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: string; readonly repair: string } {
  try {
    const parsed: unknown = Bun.TOML.parse(text);
    const root = asRecord(parsed);
    if (root === undefined) {
      return {
        ok: false,
        reason: `bunfig.toml (${label}) did not parse as a TOML table.`,
        repair: `fix the TOML table structure in bunfig.toml, then rerun the Template upgrade.`,
      };
    }
    return { ok: true, root };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason: `bunfig.toml (${label}) is not valid TOML: ${detail}.`,
      repair: `fix the TOML syntax in bunfig.toml, then rerun the Template upgrade.`,
    };
  }
}

function parsePreloadList(label: string, preload: unknown): ParsedPreloads {
  if (!Array.isArray(preload)) {
    return {
      ok: false,
      reason: `bunfig.toml (${label}) [test].preload must be an array of non-empty strings.`,
      repair: `write [test] preload as an array of string paths in bunfig.toml, then rerun the Template upgrade.`,
    };
  }
  const entries: string[] = [];
  for (const item of preload) {
    if (typeof item !== "string" || item.trim() === "") {
      return {
        ok: false,
        reason: `bunfig.toml (${label}) [test].preload contains a non-string or empty entry.`,
        repair: `keep only non-empty string paths in [test] preload in bunfig.toml, then rerun the Template upgrade.`,
      };
    }
    entries.push(item);
  }
  return { ok: true, entries };
}

function parsePreloads(label: string, text: string): ParsedPreloads {
  const document = parseTomlDocument(label, text);
  if (!document.ok) return document;
  if (!Object.hasOwn(document.root, "test")) return { ok: true, entries: [] };
  const testSection = asRecord(document.root.test);
  if (testSection === undefined) {
    return {
      ok: false,
      reason: `bunfig.toml (${label}) has a non-table [test] entry.`,
      repair: `make [test] a TOML table in bunfig.toml, then rerun the Template upgrade.`,
    };
  }
  if (!Object.hasOwn(testSection, "preload")) return { ok: true, entries: [] };
  return parsePreloadList(label, testSection.preload);
}

function dedupeStrings(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function arraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function formatPreloadAssignment(
  entries: readonly string[],
  indent: string,
): string {
  const quoted = entries.map((entry) => JSON.stringify(entry));
  const singleLine = `${indent}preload = [${quoted.join(", ")}]`;
  if (singleLine.length <= 80) return singleLine;
  const body = quoted.map((item) => `${indent}  ${item},`).join("\n");
  return `${indent}preload = [\n${body}\n${indent}]`;
}

interface ArrayScanState {
  depth: number;
  started: boolean;
  quote: '"' | "'" | null;
  escaped: boolean;
}

function stepQuotedCharacter(state: ArrayScanState, ch: string): void {
  if (state.quote === '"' && state.escaped) {
    state.escaped = false;
  } else if (state.quote === '"' && ch === "\\") {
    state.escaped = true;
  } else if (ch === state.quote) {
    state.quote = null;
  }
}

function stepUnquotedCharacter(
  state: ArrayScanState,
  ch: string,
): "stop" | "done" | "continue" {
  if (ch === "#") return "stop";
  if (ch === '"' || ch === "'") {
    state.quote = ch;
    return "continue";
  }
  if (ch === "[") {
    state.depth += 1;
    state.started = true;
  } else if (ch === "]") {
    state.depth -= 1;
    if (state.started && state.depth === 0) return "done";
  }
  return "continue";
}

function scanArrayLine(state: ArrayScanState, line: string): boolean {
  for (const ch of line) {
    if (state.quote !== null) {
      stepQuotedCharacter(state, ch);
      continue;
    }
    const step = stepUnquotedCharacter(state, ch);
    if (step === "stop") break;
    if (step === "done") return true;
  }
  state.escaped = false;
  return false;
}

function scanArrayEndLine(
  lines: readonly string[],
  startLine: number,
): number | undefined {
  const state: ArrayScanState = {
    depth: 0,
    started: false,
    quote: null,
    escaped: false,
  };
  for (let row = startLine; row < lines.length; row += 1) {
    if (scanArrayLine(state, lines[row] ?? "")) return row;
  }
  return undefined;
}

interface PreloadLocation {
  readonly testHeaderRow?: number;
  readonly preloadRow?: number;
  readonly indent: string;
}

function sectionHeaderName(line: string): string | undefined {
  const section = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
  return section?.[1]?.trim();
}

function preloadIndent(line: string): string | undefined {
  const match = /^(\s*)preload\s*=/.exec(line);
  return match === null ? undefined : (match[1] ?? "");
}

function makePreloadLocation(
  testHeaderRow: number | undefined,
  preloadRow?: number,
  indent = "",
): PreloadLocation {
  return {
    ...(testHeaderRow === undefined ? {} : { testHeaderRow }),
    ...(preloadRow === undefined ? {} : { preloadRow }),
    indent,
  };
}

function findTestPreloadLocation(lines: readonly string[]): PreloadLocation {
  let inTestSection = false;
  let testHeaderRow: number | undefined;
  for (let row = 0; row < lines.length; row += 1) {
    const line = lines[row] ?? "";
    const header = sectionHeaderName(line);
    if (header !== undefined) {
      inTestSection = header === "test";
      if (inTestSection) testHeaderRow = row;
      continue;
    }
    if (!inTestSection) continue;
    const indent = preloadIndent(line);
    if (indent !== undefined) {
      return makePreloadLocation(testHeaderRow, row, indent);
    }
  }
  return makePreloadLocation(testHeaderRow);
}

function joinWithTrailingNewline(
  lines: readonly string[],
  trailingNewline: boolean,
): string {
  const joined = lines.join("\n");
  return trailingNewline ? `${joined}\n` : joined;
}

function replaceTestPreloadText(
  text: string,
  entries: readonly string[],
): string | undefined {
  const trailingNewline = text.endsWith("\n");
  const lines = (trailingNewline ? text.slice(0, -1) : text).split(/\r?\n/);
  const location = findTestPreloadLocation(lines);
  if (location.preloadRow !== undefined) {
    const endRow = scanArrayEndLine(lines, location.preloadRow);
    if (endRow === undefined) return undefined;
    const replacement = formatPreloadAssignment(entries, location.indent);
    return joinWithTrailingNewline(
      [
        ...lines.slice(0, location.preloadRow),
        ...replacement.split("\n"),
        ...lines.slice(endRow + 1),
      ],
      trailingNewline,
    );
  }
  if (entries.length === 0) return text;
  const assignment = formatPreloadAssignment(entries, "");
  if (location.testHeaderRow !== undefined) {
    return joinWithTrailingNewline(
      [
        ...lines.slice(0, location.testHeaderRow + 1),
        ...assignment.split("\n"),
        ...lines.slice(location.testHeaderRow + 1),
      ],
      trailingNewline,
    );
  }
  const base = text.replace(/\n*$/, "");
  const suffix = `[test]\n${assignment}\n`;
  return base === "" ? suffix : `${base}\n\n${suffix}`;
}

function mergeBunfigPreload(
  options: BunfigPreloadOptions,
): BunfigPreloadMergeResult {
  const ours = parsePreloads("repository", options.oursText);
  if (!ours.ok)
    return { kind: "refused", reason: ours.reason, repair: ours.repair };
  const old = parsePreloads("template base", options.oldText);
  if (!old.ok)
    return { kind: "refused", reason: old.reason, repair: old.repair };
  const next = parsePreloads("template target", options.newText);
  if (!next.ok)
    return { kind: "refused", reason: next.reason, repair: next.repair };

  const templatePreloads = dedupeStrings(next.entries);
  const oldSet = new Set(old.entries);
  const nextSet = new Set(templatePreloads);
  const consumerPreloads = dedupeStrings(
    ours.entries.filter((entry) => !oldSet.has(entry) && !nextSet.has(entry)),
  );
  const merged = [...templatePreloads, ...consumerPreloads];
  if (arraysEqual(ours.entries, merged) && options.oursText === options.newText)
    return { kind: "unchanged" };
  const rewritten = replaceTestPreloadText(options.oursText, merged);
  if (rewritten === undefined) {
    return {
      kind: "refused",
      reason: "bunfig.toml [test].preload could not be located cleanly.",
      repair:
        "format [test] preload as a TOML array in bunfig.toml, then rerun the Template upgrade.",
    };
  }
  return rewritten === options.oursText
    ? { kind: "unchanged" }
    : { kind: "merged", text: rewritten };
}

export async function mergeBunfigUpgradeFile(options: {
  readonly targetFolder: string;
  readonly relativePath: string;
  readonly oursBytes: Uint8Array;
  readonly oldBytes: Uint8Array;
  readonly newBytes: Uint8Array;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<
  | { readonly outcome: "merge" | "conflict"; readonly reason?: string }
  | undefined
> {
  const oursText = decodeUtf8(options.oursBytes);
  const oldText = decodeUtf8(options.oldBytes);
  const newText = decodeUtf8(options.newBytes);
  if (oursText === undefined || oldText === undefined || newText === undefined)
    return undefined;
  const mergedOurs = mergeBunfigPreload({ oursText, oldText, newText });
  switch (mergedOurs.kind) {
    case "refused":
      return {
        outcome: "conflict",
        reason: `${mergedOurs.reason} Repair: ${mergedOurs.repair}`,
      };
    case "unchanged":
    case "merged": {
      const oursNormalized =
        mergedOurs.kind === "merged" ? mergedOurs.text : oursText;
      const oursParsed = parsePreloads("merged", oursNormalized);
      if (!oursParsed.ok) {
        return {
          outcome: "conflict",
          reason: `${oursParsed.reason} Repair: ${oursParsed.repair}`,
        };
      }
      const oldNormalized = replaceTestPreloadText(oldText, oursParsed.entries);
      const newNormalized = replaceTestPreloadText(newText, oursParsed.entries);
      if (oldNormalized === undefined || newNormalized === undefined) {
        return undefined;
      }
      const oursPath = join(options.targetFolder, options.relativePath);
      await writeFile(oursPath, oursNormalized);
      const scratch = await mkdtemp(join(tmpdir(), "template-upgrade-bunfig-"));
      try {
        const oldPath = join(scratch, "old.toml");
        const newPath = join(scratch, "new.toml");
        await writeFile(oldPath, oldNormalized);
        await writeFile(newPath, newNormalized);
        const result = gitMergeFile(oursPath, oldPath, newPath, options.env);
        return { outcome: result === "clean" ? "merge" : "conflict" };
      } finally {
        await rm(scratch, { force: true, recursive: true });
      }
    }
    default: {
      const unhandled: never = mergedOurs;
      return unhandled;
    }
  }
}
