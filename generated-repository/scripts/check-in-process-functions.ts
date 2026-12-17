import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { branchChanges, branchGit, zeroSeparated } from "./branch-changes.ts";
import {
  IN_PROCESS_DOCS_URL,
  IN_PROCESS_FUNCTIONS_FILE,
  isInProcessScopePath,
  type FileCoverage,
  mergeCoverageReports,
  parseCoverageReport,
  parseRecordedInProcessFunctions,
  type RecordedFileEntry,
} from "./in-process-functions-report.ts";
import { byCodeUnit } from "./recorded-hits-json.ts";
import { entryRefusalOf, runEntry } from "./refusal-entry.ts";

const CHECK_NAME = "check:in-process-functions";
const DEFAULT_REPORT = ".coverage/lcov.info";
const RECORDED_ABOUT =
  "Source files with unhit functions or absent from .coverage/lcov.info when the in-process functions gate landed. This list may only shrink: lower unhit or remove an entry as tests call its functions in-process.";

export type InProcessRefusal = {
  readonly kind:
    | "incomplete-report"
    | "missing-report"
    | "malformed-report"
    | "invalid-recorded"
    | "absent-changed"
    | "unhit-exceeded"
    | "new-file-unhit"
    | "stale-recorded";
  readonly message: string;
};

export type JudgeInput = {
  readonly coverage: ReadonlyMap<string, FileCoverage>;
  readonly recorded: ReadonlyMap<string, RecordedFileEntry>;
  readonly changedPaths: readonly string[];
  readonly basePaths: ReadonlySet<string>;
  readonly fileExists: (path: string) => boolean;
  readonly recordedPath?: string;
};

export type RunOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly writeStderr?: (text: string) => void;
};

type ParsedArgs =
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
  | { readonly kind: "error"; readonly message: string };

export function formatRefusalLine(refusal: InProcessRefusal): string {
  return `${CHECK_NAME}: ${refusal.message} (${IN_PROCESS_DOCS_URL})`;
}

function judgeChangedFile(
  path: string,
  input: JudgeInput,
): InProcessRefusal | undefined {
  const isNew = !input.basePaths.has(path);
  const covered = input.coverage.get(path);
  const recorded = input.recorded.get(path);
  if (covered === undefined) {
    if (!isNew && recorded?.kind === "absent") return undefined;
    return {
      kind: "absent-changed",
      message: `${path} is absent from the coverage report (0 of its functions ran in-process). Repair: add a test that imports and calls this file's functions, then run bun run test and bun run ${CHECK_NAME} again.`,
    };
  }
  if (isNew) {
    if (covered.unhit > 0)
      return {
        kind: "new-file-unhit",
        message: `new file ${path} has ${covered.unhit} unhit function(s) (${covered.hit}/${covered.found} hit; new files allow 0; Bun lcov reports counts, not function names). Repair: add a test that imports and calls this file's functions, then run bun run test and bun run ${CHECK_NAME} again.`,
      };
    return undefined;
  }
  if (recorded?.kind === "absent") return undefined;
  const allowed = recorded?.kind === "unhit" ? recorded.unhit : 0;
  if (covered.unhit > allowed)
    return {
      kind: "unhit-exceeded",
      message: `${path} has ${covered.unhit} unhit function(s) (${covered.hit}/${covered.found} hit; recorded ${allowed}; Bun lcov reports counts, not function names). Repair: add a test that imports and calls this file's functions, then run bun run test and bun run ${CHECK_NAME} again.`,
    };
  return undefined;
}

function judgeRecordedEntry(
  path: string,
  entry: RecordedFileEntry,
  input: JudgeInput,
  recordedPath: string,
): InProcessRefusal | undefined {
  if (!input.fileExists(path))
    return {
      kind: "stale-recorded",
      message: `${recordedPath} records ${path}, which no longer exists (stale entry). Repair: remove ${path} from ${recordedPath}, then run bun run ${CHECK_NAME} again.`,
    };
  const covered = input.coverage.get(path);
  if (covered === undefined) return undefined;
  if (entry.kind === "absent") {
    const next =
      covered.unhit === 0
        ? `remove ${path} from ${recordedPath}`
        : `update ${path} in ${recordedPath} to unhit: ${covered.unhit}`;
    return {
      kind: "stale-recorded",
      message: `${recordedPath} records ${path} as absent, but the coverage report now covers it with ${covered.unhit} unhit function(s) (stale entry). Repair: ${next}, then run bun run ${CHECK_NAME} again.`,
    };
  }
  if (covered.unhit < entry.unhit) {
    const next =
      covered.unhit === 0
        ? `remove ${path} from ${recordedPath}`
        : `lower ${path} in ${recordedPath} to unhit: ${covered.unhit}`;
    return {
      kind: "stale-recorded",
      message: `${recordedPath} records ${entry.unhit} unhit function(s) for ${path}, which now has ${covered.unhit} (stale entry). Repair: ${next}, then run bun run ${CHECK_NAME} again.`,
    };
  }
  return undefined;
}

export function judgeInProcessFunctions(
  input: JudgeInput,
): readonly InProcessRefusal[] {
  const recordedPath = input.recordedPath ?? IN_PROCESS_FUNCTIONS_FILE;
  const refusals: InProcessRefusal[] = [];
  const inScopeChanged = input.changedPaths
    .filter((path) => isInProcessScopePath(path) && input.fileExists(path))
    .toSorted(byCodeUnit);
  for (const path of inScopeChanged) {
    const refusal = judgeChangedFile(path, input);
    if (refusal !== undefined) refusals.push(refusal);
  }
  for (const [path, entry] of [...input.recorded].toSorted(([a], [b]) =>
    byCodeUnit(a, b),
  )) {
    const refusal = judgeRecordedEntry(path, entry, input, recordedPath);
    if (refusal !== undefined) refusals.push(refusal);
  }
  return refusals;
}

function findLeftoverTempFiles(reportPath: string): string[] {
  const folder = dirname(reportPath);
  const name = basename(reportPath);
  if (!existsSync(folder)) return [];
  const prefix = `.${name}.`;
  return readdirSync(folder)
    .filter((entry) => entry.startsWith(prefix) && entry.endsWith(".tmp"))
    .toSorted(byCodeUnit);
}

function readOneReport(
  root: string,
  reportSpec: string,
  prefix = "",
):
  | {
      readonly kind: "ok";
      readonly records: ReadonlyMap<string, FileCoverage>;
    }
  | { readonly kind: "refusal"; readonly refusal: InProcessRefusal } {
  const fullPath = resolve(root, reportSpec);
  const leftovers = findLeftoverTempFiles(fullPath);
  if (leftovers.length > 0)
    return {
      kind: "refusal",
      refusal: {
        kind: "incomplete-report",
        message: `incomplete coverage report at ${reportSpec}: leftover temporary file(s) beside it (${leftovers.join(", ")}). Repair: remove .coverage and run bun run test, then run bun run ${CHECK_NAME} again.`,
      },
    };
  let text: string;
  try {
    text = readFileSync(fullPath, "utf8");
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return {
      kind: "refusal",
      refusal: {
        kind: "missing-report",
        message: `coverage report ${reportSpec} is missing or unreadable (${cause}). A missing report is never read as nothing changed. Repair: run bun run test to write ${DEFAULT_REPORT}, then run bun run ${CHECK_NAME} again.`,
      },
    };
  }
  const parsed = parseCoverageReport(text, prefix);
  if (parsed.kind === "malformed")
    return {
      kind: "refusal",
      refusal: {
        kind: "malformed-report",
        message: `coverage report ${reportSpec} is malformed (${parsed.cause}). Repair: remove .coverage and run bun run test, then run bun run ${CHECK_NAME} again.`,
      },
    };
  return { kind: "ok", records: parsed.records };
}

type ReportTarget = { readonly report: string; readonly prefix: string };

function discoverReports(
  root: string,
  explicit: readonly string[],
): readonly ReportTarget[] {
  if (explicit.length > 0)
    return explicit.map((report) => ({ report, prefix: "" }));
  const targets: ReportTarget[] = [];
  const rootReport = join(root, DEFAULT_REPORT);
  if (existsSync(rootReport) || findLeftoverTempFiles(rootReport).length > 0)
    targets.push({ report: DEFAULT_REPORT, prefix: "" });
  const packagesDir = join(root, "packages");
  if (existsSync(packagesDir)) {
    const entries = readdirSync(packagesDir, { withFileTypes: true }).toSorted(
      (left, right) => byCodeUnit(left.name, right.name),
    );
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const prefix = `packages/${entry.name}`;
      const report = `${prefix}/${DEFAULT_REPORT}`;
      if (
        existsSync(join(root, report)) ||
        findLeftoverTempFiles(join(root, report)).length > 0
      )
        targets.push({ report, prefix });
    }
  }
  return targets;
}

function parseCliArgs(
  rawArgs: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): ParsedArgs {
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
        message: `unknown argument ${JSON.stringify(arg)}. Repair: run bun run ${CHECK_NAME} [--base <rev>] [--head <rev>] [--report <path>] [--record].`,
      };
    const value = rawArgs[++index];
    if (value === undefined || value === "")
      return {
        kind: "error",
        message: `missing value for ${arg}. Repair: pass a value after ${arg}, then run bun run ${CHECK_NAME} again.`,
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

function recordHits(
  root: string,
  recordedPath: string,
  coverage: ReadonlyMap<string, FileCoverage>,
  reason: string,
  approved: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
): void {
  const git = branchGit({
    root,
    base: "HEAD",
    rerun: `bun run ${CHECK_NAME}`,
    env,
  });
  const tracked = zeroSeparated(git("ls-files", "-z"))
    .filter(isInProcessScopePath)
    .toSorted(byCodeUnit);
  const files: Record<string, object> = {};
  for (const path of tracked) {
    const covered = coverage.get(path);
    const extra = approved === undefined ? {} : { approved };
    if (covered === undefined) files[path] = { absent: true, reason, ...extra };
    else if (covered.unhit > 0)
      files[path] = { unhit: covered.unhit, reason, ...extra };
  }
  const outputPath = resolve(root, recordedPath);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    `${JSON.stringify({ about: RECORDED_ABOUT, files }, null, 2)}\n`,
  );
}

function isRegularFile(root: string, path: string): boolean {
  return (
    lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true
  );
}

function loadCoverage(
  root: string,
  targets: readonly ReportTarget[],
):
  | { readonly kind: "ok"; readonly coverage: Map<string, FileCoverage> }
  | { readonly kind: "refusal"; readonly refusal: InProcessRefusal } {
  const loaded: ReadonlyMap<string, FileCoverage>[] = [];
  for (const target of targets) {
    const read = readOneReport(root, target.report, target.prefix);
    if (read.kind === "refusal") return read;
    loaded.push(read.records);
  }
  return { kind: "ok", coverage: mergeCoverageReports(loaded) };
}

export function runCheckInProcessFunctions(
  rawArgs: readonly string[] = process.argv.slice(2),
  options: RunOptions = {},
): number {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const writeStderr =
    options.writeStderr ?? process.stderr.write.bind(process.stderr);
  const args = parseCliArgs(rawArgs, env, cwd);
  if (args.kind === "error") {
    writeStderr(
      `${formatRefusalLine({ kind: "invalid-recorded", message: args.message })}\n`,
    );
    return 1;
  }
  const discovered = discoverReports(args.root, args.reports);
  if (args.record) {
    const targets =
      discovered.length > 0
        ? discovered
        : [{ report: DEFAULT_REPORT, prefix: "" }];
    const loaded = loadCoverage(args.root, targets);
    if (loaded.kind === "refusal") {
      writeStderr(`${formatRefusalLine(loaded.refusal)}\n`);
      return 1;
    }
    recordHits(
      args.root,
      args.recorded,
      loaded.coverage,
      args.reason,
      args.approved,
      env,
    );
    return 0;
  }
  const { mergeBase, changedPaths, git } = branchChanges({
    root: args.root,
    base: args.base,
    head: args.head,
    rerun: `bun run ${CHECK_NAME}`,
    env,
  });
  const needsReport =
    args.reports.length > 0 ||
    changedPaths.some(
      (path) => isInProcessScopePath(path) || path === args.recorded,
    );
  if (discovered.length === 0 && !needsReport) return 0;
  const targets =
    discovered.length > 0
      ? discovered
      : [{ report: DEFAULT_REPORT, prefix: "" }];
  const loaded = loadCoverage(args.root, targets);
  if (loaded.kind === "refusal") {
    writeStderr(`${formatRefusalLine(loaded.refusal)}\n`);
    return 1;
  }
  const recordedFullPath = resolve(args.root, args.recorded);
  let recorded: ReadonlyMap<string, RecordedFileEntry> = new Map();
  if (existsSync(recordedFullPath)) {
    const parsedRecorded = parseRecordedInProcessFunctions(
      readFileSync(recordedFullPath, "utf8"),
      args.recorded,
    );
    if (parsedRecorded.kind === "invalid") {
      writeStderr(
        `${formatRefusalLine({
          kind: "invalid-recorded",
          message: `${parsedRecorded.cause}. Repair: restore the expected shape in ${args.recorded}, then run bun run ${CHECK_NAME} again.`,
        })}\n`,
      );
      return 1;
    }
    recorded = parsedRecorded.files;
  }
  const basePaths = new Set(
    zeroSeparated(git("ls-tree", "-r", "-z", "--name-only", mergeBase)),
  );
  const refusals = judgeInProcessFunctions({
    coverage: loaded.coverage,
    recorded,
    changedPaths,
    basePaths,
    fileExists: (path) => isRegularFile(args.root, path),
    recordedPath: args.recorded,
  });
  for (const refusal of refusals)
    writeStderr(`${formatRefusalLine(refusal)}\n`);
  return refusals.length > 0 ? 1 : 0;
}

export const inProcessFunctionsRecordedList = {
  file: IN_PROCESS_FUNCTIONS_FILE,
  gate: "the in-process functions check",
  repair: "add a test that imports and calls the file's functions",
  entries: (file: string, text: string) => {
    const parsed = parseRecordedInProcessFunctions(text, file);
    if (parsed.kind === "invalid")
      throw new Error(
        `${file} is not { "about"?: string, "files": { "<path>": { unhit, reason, approved? } | { absent: true, reason, approved? } } }, so the recorded lists check cannot read it. Repair: restore that shape, then run bun run check:names --against <base> again.`,
      );
    return [...parsed.files].map(([path, entry]) => ({
      identity: JSON.stringify([path]),
      label:
        entry.kind === "absent"
          ? `a recorded absent in-process coverage hit for ${path}`
          : `a recorded in-process unhit function count for ${path}`,
      size: entry.kind === "absent" ? Number.MAX_SAFE_INTEGER : entry.unhit,
      approved: entry.approved,
      path,
    }));
  },
};

if (import.meta.main)
  await runEntry(entryRefusalOf(CHECK_NAME), runCheckInProcessFunctions);
