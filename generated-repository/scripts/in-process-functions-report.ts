import { posix, resolve } from "node:path";
import { asPlainObject, parseJsonValue } from "./recorded-hits-json.ts";
import { isOutOfScopeFile } from "./in-process-source-files.ts";
import { refusalDocsUrl, refusalLine } from "./refusal-entry.ts";

export const IN_PROCESS_FUNCTIONS_FILE =
  "recorded-hits/in-process-functions.json";
export const IN_PROCESS_DOCS_URL = refusalDocsUrl({
  page: "check-in-process-functions",
});

const SOURCE_EXTENSION = /\.(?:[cm]?[jt]s|tsx)$/;
const DECLARATION_EXTENSION = /\.d\.[cm]?ts$/;
const TEST_FILE_PATTERN = /[._](?:test|spec)\.[cm]?[jt]sx?$/;
const WORKSPACE_SRC_PATTERN = /^packages\/[^/]+\/src\//;
const SCOPE_PREFIXES = [
  "src/",
  "scripts/",
  "generated-repository/scripts/",
  "config/",
] as const;
const KNOWN_LCOV_TAGS = new Set([
  "TN",
  "SF",
  "FN",
  "FNDA",
  "FNF",
  "FNH",
  "BRDA",
  "BRF",
  "BRH",
  "DA",
  "LF",
  "LH",
]);

export type FileCoverage = {
  readonly path: string;
  readonly found: number;
  readonly hit: number;
  readonly unhit: number;
};

export type CoverageParseResult =
  | {
      readonly kind: "ok";
      readonly records: ReadonlyMap<string, FileCoverage>;
    }
  | { readonly kind: "malformed"; readonly cause: string };

export type RecordedFileEntry =
  | {
      readonly kind: "unhit";
      readonly unhit: number;
      readonly reason: string;
      readonly approved?: string;
    }
  | {
      readonly kind: "absent";
      readonly reason: string;
      readonly approved?: string;
    };

export type RecordedParseResult =
  | {
      readonly kind: "ok";
      readonly files: ReadonlyMap<string, RecordedFileEntry>;
    }
  | { readonly kind: "invalid"; readonly cause: string };

function normalizePath(raw: string, prefix: string): string {
  const slashes = raw.replaceAll("\\", "/");
  const joined =
    prefix === "" || slashes.startsWith("/")
      ? slashes
      : posix.join(prefix, slashes);
  return posix.normalize(joined).replace(/^\.\//, "");
}

function isSafeRelativePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\")) return false;
  return !path.split("/").some((segment) => segment === "..");
}

function parseNonNegativeInt(raw: string): number | undefined {
  if (!/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

export function isInProcessScopePath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/").replace(/^\.\//, "");
  if (
    !SOURCE_EXTENSION.test(normalized) ||
    DECLARATION_EXTENSION.test(normalized) ||
    TEST_FILE_PATTERN.test(normalized) ||
    isOutOfScopeFile(normalized)
  )
    return false;
  return (
    SCOPE_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
    WORKSPACE_SRC_PATTERN.test(normalized)
  );
}

type RecordAccumulator = {
  sf: string | undefined;
  fnf: number | undefined;
  fnh: number | undefined;
};

function finishRecord(
  current: RecordAccumulator,
  prefix: string,
  lineNumber: number,
  records: Map<string, FileCoverage>,
): string | undefined {
  if (current.sf === undefined)
    return `line ${lineNumber}: end_of_record without SF`;
  if (current.fnf === undefined || current.fnh === undefined)
    return `line ${lineNumber}: missing FNF or FNH for ${current.sf}`;
  const found = current.fnf;
  const hit = current.fnh;
  if (hit > found)
    return `line ${lineNumber}: FNH (${hit}) exceeds FNF (${found}) for ${current.sf}`;
  const path = normalizePath(current.sf, prefix);
  records.set(path, { path, found, hit, unhit: found - hit });
  return undefined;
}

function applyLcovLine(
  trimmed: string,
  lineNumber: number,
  current: RecordAccumulator,
): string | undefined {
  const colon = trimmed.indexOf(":");
  if (colon <= 0) return `line ${lineNumber}: expected TAG:value`;
  const tag = trimmed.slice(0, colon);
  const value = trimmed.slice(colon + 1);
  if (!KNOWN_LCOV_TAGS.has(tag))
    return `line ${lineNumber}: unknown LCOV tag ${JSON.stringify(tag)}`;
  if (tag === "SF") {
    if (value.trim() === "") return `line ${lineNumber}: empty SF path`;
    if (current.sf !== undefined)
      return `line ${lineNumber}: duplicate SF before end_of_record`;
    current.sf = value.trim();
    return undefined;
  }
  if (tag === "FNF" || tag === "FNH") {
    const parsed = parseNonNegativeInt(value.trim());
    if (parsed === undefined)
      return `line ${lineNumber}: invalid ${tag} value ${JSON.stringify(value)}`;
    if (tag === "FNF") {
      if (current.fnf !== undefined)
        return `line ${lineNumber}: duplicate FNF before end_of_record`;
      current.fnf = parsed;
    } else {
      if (current.fnh !== undefined)
        return `line ${lineNumber}: duplicate FNH before end_of_record`;
      current.fnh = parsed;
    }
  }
  return undefined;
}

export function parseCoverageReport(
  text: string,
  prefix = "",
): CoverageParseResult {
  const records = new Map<string, FileCoverage>();
  let current: RecordAccumulator = {
    sf: undefined,
    fnf: undefined,
    fnh: undefined,
  };
  let hasRecordContent = false;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const trimmed = raw.trim();
    if (trimmed === "") continue;
    const lineNumber = index + 1;
    if (trimmed === "end_of_record") {
      const error = finishRecord(current, prefix, lineNumber, records);
      if (error !== undefined) return { kind: "malformed", cause: error };
      current = { sf: undefined, fnf: undefined, fnh: undefined };
      hasRecordContent = false;
      continue;
    }
    hasRecordContent = true;
    const error = applyLcovLine(trimmed, lineNumber, current);
    if (error !== undefined) return { kind: "malformed", cause: error };
  }
  if (hasRecordContent || current.sf !== undefined)
    return { kind: "malformed", cause: "unterminated record at end of file" };
  if (records.size === 0)
    return { kind: "malformed", cause: "report contains no SF records" };
  return { kind: "ok", records };
}

export function mergeCoverageReports(
  reports: readonly ReadonlyMap<string, FileCoverage>[],
): Map<string, FileCoverage> {
  const merged = new Map<string, FileCoverage>();
  for (const report of reports) {
    for (const [path, entry] of report) {
      const existing = merged.get(path);
      if (existing === undefined) {
        merged.set(path, entry);
        continue;
      }
      const found = Math.max(existing.found, entry.found);
      const hit = Math.min(found, Math.max(existing.hit, entry.hit));
      merged.set(path, { path, found, hit, unhit: found - hit });
    }
  }
  return merged;
}

function parseRecordedEntry(
  path: string,
  value: unknown,
  file: string,
): RecordedFileEntry | string {
  const own = asPlainObject(value);
  if (own === undefined) return `${file}: entry for ${path} must be an object`;
  for (const key of own.keys())
    if (!["unhit", "absent", "reason", "approved"].includes(key))
      return `${file}: entry for ${path} has unknown field ${JSON.stringify(key)}`;
  const reason = own.get("reason");
  if (typeof reason !== "string" || reason.trim() === "")
    return `${file}: entry for ${path} needs a non-empty string reason`;
  const rawApproved = own.get("approved");
  if (rawApproved !== undefined && typeof rawApproved !== "string")
    return `${file}: entry for ${path} field approved must be a string`;
  const approved =
    rawApproved === undefined || rawApproved.trim() === ""
      ? undefined
      : rawApproved.trim();
  const absent = own.get("absent");
  const unhit = own.get("unhit");
  if (absent === true && unhit === undefined)
    return approved === undefined
      ? { kind: "absent", reason }
      : { kind: "absent", reason, approved };
  if (
    absent === undefined &&
    typeof unhit === "number" &&
    Number.isSafeInteger(unhit) &&
    unhit >= 1
  )
    return approved === undefined
      ? { kind: "unhit", unhit, reason }
      : { kind: "unhit", unhit, reason, approved };
  return `${file}: entry for ${path} must set either absent: true or a positive integer unhit`;
}

export function parseRecordedInProcessFunctions(
  text: string,
  file: string,
): RecordedParseResult {
  const parsed = parseJsonValue(text);
  if (parsed.kind === "invalid")
    return {
      kind: "invalid",
      cause: `${file} is not valid JSON: ${parsed.detail}`,
    };
  const root = asPlainObject(parsed.value);
  if (root === undefined)
    return { kind: "invalid", cause: `${file} must be a JSON object` };
  for (const key of root.keys())
    if (key !== "about" && key !== "files")
      return {
        kind: "invalid",
        cause: `${file} has unknown top-level field ${JSON.stringify(key)}`,
      };
  const about = root.get("about");
  if (about !== undefined && typeof about !== "string")
    return { kind: "invalid", cause: `${file} field "about" must be a string` };
  const filesObject = asPlainObject(root.get("files"));
  if (filesObject === undefined)
    return { kind: "invalid", cause: `${file} must have a "files" object` };
  const files = new Map<string, RecordedFileEntry>();
  for (const [path, raw] of filesObject) {
    if (!isSafeRelativePath(path))
      return {
        kind: "invalid",
        cause: `${file}: path ${JSON.stringify(path)} must be a relative path without ".." segments`,
      };
    const entry = parseRecordedEntry(path, raw, file);
    if (typeof entry === "string") return { kind: "invalid", cause: entry };
    files.set(path, entry);
  }
  return { kind: "ok", files };
}

export const DEFAULT_REPORT = ".coverage/lcov.info";

function testRunCommand(report: string): string | undefined {
  if (report === DEFAULT_REPORT) return "bun run test";
  return /^packages\/[^/]+\/\.coverage\/lcov\.info$/.test(report)
    ? "bunx turbo run test --force"
    : undefined;
}

export function missingReportRepair(checkName: string, report: string): string {
  const path = posix.normalize(report);
  const command = testRunCommand(path);
  return command === undefined
    ? `write a coverage report file at ${report} with the command that makes it, then run the same bun run ${checkName} command again.`
    : `run ${command} to write ${path}, then run bun run ${checkName} again.`;
}

export function reportRepair(
  checkName: string,
  report: string,
  leftovers: readonly string[] = [],
): string {
  const path = posix.normalize(report);
  const command = testRunCommand(path);
  if (command !== undefined)
    return `remove ${posix.dirname(path)} and run ${command}, then run bun run ${checkName} again.`;
  const removal =
    leftovers.length === 0
      ? ""
      : `remove ${leftovers.map((entry) => JSON.stringify(entry)).join(" and ")}, then `;
  return `${removal}write ${report} again with the command that makes it, then run the same bun run ${checkName} command again.`;
}

export type ParsedInProcessArgs =
  | {
      readonly kind: "ok";
      readonly base: string;
      readonly head: string;
      readonly root: string;
      readonly reports: readonly string[];
      readonly recorded: string;
      readonly record: boolean;
      readonly reason: string;
      readonly approved: string | undefined;
    }
  | {
      readonly kind: "error";
      readonly cause: string;
      readonly repair: string;
    };

export function parseInProcessCliArgs(
  rawArgs: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  checkName: string,
): ParsedInProcessArgs {
  let base = env.BASE ?? "origin/main";
  let head = "HEAD";
  let root = cwd;
  const reports: string[] = [];
  let recorded = IN_PROCESS_FUNCTIONS_FILE;
  let record = false;
  let reason = "Recorded on upgrade";
  let approved: string | undefined;
  const valueFlags = new Set([
    "--base",
    "--head",
    "--root",
    "--report",
    "--recorded",
    "--reason",
    "--approved",
  ]);
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index] ?? "";
    if (arg === "--record") {
      record = true;
      continue;
    }
    if (!valueFlags.has(arg))
      return {
        kind: "error",
        cause: `unknown argument ${JSON.stringify(arg)}.`,
        repair: `run bun run ${checkName} [--base <rev>] [--head <rev>] [--report <path>] [--record].`,
      };
    const value = rawArgs[++index];
    if (value === undefined || value.trim() === "")
      return {
        kind: "error",
        cause: `missing value for ${arg}.`,
        repair: `pass a value after ${arg}, then run bun run ${checkName} again.`,
      };
    if (arg === "--base") base = value;
    else if (arg === "--head") head = value;
    else if (arg === "--root") root = resolve(cwd, value);
    else if (arg === "--report") reports.push(value);
    else if (arg === "--recorded") recorded = value;
    else if (arg === "--reason") reason = value;
    else approved = value;
  }
  return {
    kind: "ok",
    base,
    head,
    root,
    reports,
    recorded,
    record,
    reason,
    approved,
  };
}

export const ABSENT_ENTRY_SIZE = Number.MAX_SAFE_INTEGER;

export const inProcessFunctionsRecordedList = {
  file: IN_PROCESS_FUNCTIONS_FILE,
  gate: "the in-process functions check",
  repair: "add a test that imports and calls the file's functions",
  entries: (file: string, text: string) => {
    const parsed = parseRecordedInProcessFunctions(text, file);
    if (parsed.kind === "invalid")
      throw new Error(
        refusalLine({
          cause: `${file} is not { "about"?: string, "files": { "<path>": { unhit, reason, approved? } | { absent: true, reason, approved? } } }, so the recorded lists check cannot read it.`,
          repair:
            "restore that shape, then run bun run check:names --against <base> again.",
          docs: IN_PROCESS_DOCS_URL,
        }),
      );
    return [...parsed.files].map(([path, entry]) => ({
      identity: JSON.stringify([path]),
      label:
        entry.kind === "absent"
          ? `a recorded absent in-process coverage hit for ${path}`
          : `a recorded in-process unhit function count for ${path}`,
      size: entry.kind === "absent" ? ABSENT_ENTRY_SIZE : entry.unhit,
      approved: entry.approved,
      path,
    }));
  },
};
