import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { branchChanges, branchGit, gitPathList } from "./branch-changes.ts";
import {
  ABSENT_ENTRY_SIZE,
  DEFAULT_REPORT,
  IN_PROCESS_DOCS_URL,
  inProcessFunctionsRecordedList as reportRecordedList,
  IN_PROCESS_FUNCTIONS_FILE,
  isInProcessScopePath,
  type FileCoverage,
  mergeCoverageReports,
  missingReportRepair,
  parseCoverageReport,
  parseInProcessCliArgs,
  parseRecordedInProcessFunctions,
  type RecordedFileEntry,
  reportRepair,
} from "./in-process-functions-report.ts";
import {
  isRegularFile,
  leavesNoRuntimeCode,
  outOfScopeImports,
} from "./in-process-source-files.ts";
import { byCodeUnit } from "./recorded-hits-json.ts";
import { entryRefusalOf, refusalLine, runEntry } from "./refusal-entry.ts";
import { decodeStrict } from "./strict-text.ts";
import {
  inScopeOf,
  type TemplateSourceFiles,
  templateOwnedPaths,
  templateSourceFiles,
} from "./template-files.ts";

const CHECK_NAME = "check:in-process-functions";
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
    | "stale-recorded"
    | "story-imported";
  readonly cause: string;
  readonly repair: string;
};

export type JudgeInput = {
  readonly coverage: ReadonlyMap<string, FileCoverage>;
  readonly recorded: ReadonlyMap<string, RecordedFileEntry>;
  readonly changedPaths: readonly string[];
  readonly basePaths: ReadonlySet<string>;
  readonly fileExists: (path: string) => boolean;
  readonly leavesNoRuntimeCode?: (path: string) => boolean;
  readonly recordedPath?: string;
  readonly templateOwned?: ReadonlySet<string>;
  readonly inScope?: (path: string) => boolean;
  readonly templateSource?: (paths: readonly string[]) => TemplateSourceFiles;
};

export type RunOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cwd?: string;
  readonly writeStderr?: (text: string) => void;
  readonly templateRepository?: string;
};

export function formatRefusalLine(refusal: InProcessRefusal): string {
  return refusalLine({
    cause: `${CHECK_NAME}: ${refusal.cause}`,
    repair: refusal.repair,
    docs: IN_PROCESS_DOCS_URL,
  });
}

function judgeChangedFile(
  path: string,
  input: JudgeInput,
): InProcessRefusal | undefined {
  const isNew = !input.basePaths.has(path);
  const covered = input.coverage.get(path);
  const recorded = input.recorded.get(path);
  const addTestRepair = `add a test that imports and calls this file's functions, then run bun run test and bun run ${CHECK_NAME} again.`;
  if (covered === undefined) {
    if (
      recorded?.kind === "absent" &&
      (!isNew || input.templateOwned?.has(path) === true)
    )
      return undefined;
    if (input.leavesNoRuntimeCode?.(path) === true) return undefined;
    return {
      kind: "absent-changed",
      cause: `${path} is absent from the coverage report (0 of its functions ran in-process).`,
      repair: addTestRepair,
    };
  }
  if (isNew) {
    if (covered.unhit > 0)
      return {
        kind: "new-file-unhit",
        cause: `new file ${path} has ${covered.unhit} unhit function(s) (${covered.hit}/${covered.found} hit; new files allow 0; Bun lcov reports counts, not function names).`,
        repair: addTestRepair,
      };
    return undefined;
  }
  if (recorded?.kind === "absent") return undefined;
  const allowed = recorded?.kind === "unhit" ? recorded.unhit : 0;
  if (covered.unhit > allowed)
    return {
      kind: "unhit-exceeded",
      cause: `${path} has ${covered.unhit} unhit function(s) (${covered.hit}/${covered.found} hit; recorded ${allowed}; Bun lcov reports counts, not function names).`,
      repair: addTestRepair,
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
      cause: `${recordedPath} records ${path}, which no longer exists (stale entry).`,
      repair: `remove ${path} from ${recordedPath}, then run bun run ${CHECK_NAME} again.`,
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
      cause: `${recordedPath} records ${path} as absent, but the coverage report now covers it with ${covered.unhit} unhit function(s) (stale entry).`,
      repair: `${next}, then run bun run ${CHECK_NAME} again.`,
    };
  }
  if (covered.unhit < entry.unhit) {
    const next =
      covered.unhit === 0
        ? `remove ${path} from ${recordedPath}`
        : `lower ${path} in ${recordedPath} to unhit: ${covered.unhit}`;
    return {
      kind: "stale-recorded",
      cause: `${recordedPath} records ${entry.unhit} unhit function(s) for ${path}, which now has ${covered.unhit} (stale entry).`,
      repair: `${next}, then run bun run ${CHECK_NAME} again.`,
    };
  }
  return undefined;
}

export function judgeInProcessFunctions(
  input: JudgeInput,
): readonly InProcessRefusal[] {
  const recordedPath = input.recordedPath ?? IN_PROCESS_FUNCTIONS_FILE;
  const refusals: InProcessRefusal[] = [];
  const inScope = input.inScope ?? isInProcessScopePath;
  const refusedFiles = input.changedPaths
    .filter((path) => inScope(path) && input.fileExists(path))
    .toSorted(byCodeUnit)
    .flatMap((path) => {
      const refusal = judgeChangedFile(path, input);
      return refusal === undefined ? [] : [{ path, refusal }];
    });
  const ownedRefused = refusedFiles
    .map(({ path }) => path)
    .filter((path) => input.templateOwned?.has(path) === true);
  const tested =
    ownedRefused.length === 0
      ? undefined
      : input.templateSource?.(ownedRefused);
  for (const { path, refusal } of refusedFiles) {
    if (tested?.paths.has(path) === true) continue;
    refusals.push(
      tested !== undefined && ownedRefused.includes(path)
        ? { ...refusal, cause: `${refusal.cause} ${tested.note}` }
        : refusal,
    );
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
        cause: `incomplete coverage report at ${reportSpec}: leftover temporary file(s) beside it (${leftovers.join(", ")}).`,
        repair: reportRepair(
          CHECK_NAME,
          reportSpec,
          leftovers.map((entry) => join(dirname(reportSpec), entry)),
        ),
      },
    };
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(fullPath);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return {
      kind: "refusal",
      refusal: {
        kind: "missing-report",
        cause: `coverage report ${reportSpec} is missing or unreadable (${cause}). A missing report is never read as nothing changed.`,
        repair: missingReportRepair(CHECK_NAME, reportSpec),
      },
    };
  }
  const malformed = (cause: string) => ({
    kind: "refusal" as const,
    refusal: {
      kind: "malformed-report" as const,
      cause: `coverage report ${reportSpec} is ${cause}.`,
      repair: reportRepair(CHECK_NAME, reportSpec),
    },
  });
  const decoded = decodeStrict(bytes);
  if (decoded.kind === "not-utf8")
    return malformed(`not valid UTF-8 (${decoded.cause.message})`);
  const parsed = parseCoverageReport(decoded.text, prefix);
  if (parsed.kind === "malformed")
    return malformed(`malformed (${parsed.cause})`);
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
  const tracked = gitPathList(git, ["ls-files"])
    .filter(inScopeOf(root))
    .toSorted(byCodeUnit);
  const files: Record<string, object> = {};
  for (const path of tracked) {
    const covered = coverage.get(path);
    const extra = approved === undefined ? {} : { approved };
    if (covered === undefined) {
      if (!leavesNoRuntimeCode(root, path))
        files[path] = { absent: true, reason, ...extra };
    } else if (covered.unhit > 0)
      files[path] = { unhit: covered.unhit, reason, ...extra };
  }
  const outputPath = resolve(root, recordedPath);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(
    outputPath,
    `${JSON.stringify({ about: RECORDED_ABOUT, files }, null, 2)}\n`,
  );
}

function judgeOutOfScopeImports(
  root: string,
  git: ReturnType<typeof branchGit>,
  changedPaths: readonly string[],
): readonly InProcessRefusal[] {
  const paths = gitPathList(git, [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
  ]);
  const changed = new Set(changedPaths);
  return outOfScopeImports(
    root,
    [...new Set(paths)].toSorted(byCodeUnit),
  ).flatMap((found): readonly InProcessRefusal[] => {
    const { importer } = found;
    if (found.kind === "imports")
      return [
        {
          kind: "story-imported",
          cause: `${importer} imports the story ${found.path}. This check leaves stories out, so code that anything else uses cannot live in one.`,
          repair: `move the code ${importer} needs out of ${found.path} into a file that is not a story, and import that file, then run bun run ${CHECK_NAME} again.`,
        },
      ];
    if (!changed.has(importer)) return [];
    return [
      {
        kind: "story-imported",
        cause: `${importer} changed and cannot be read, so this check cannot tell whether it imports a story (reason: ${found.cause}).`,
        repair: `save ${importer} as UTF-8 text of at most 16 MiB in an ordinary file, then run bun run ${CHECK_NAME} again.`,
      },
    ];
  });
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
  const args = parseInProcessCliArgs(rawArgs, env, cwd, CHECK_NAME);
  if (args.kind === "error") {
    writeStderr(
      `${formatRefusalLine({
        kind: "invalid-recorded",
        cause: args.cause,
        repair: args.repair,
      })}\n`,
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
  const importRefusals = judgeOutOfScopeImports(args.root, git, changedPaths);
  for (const refusal of importRefusals)
    writeStderr(`${formatRefusalLine(refusal)}\n`);
  const inScope = inScopeOf(args.root);
  const needsReport =
    args.reports.length > 0 ||
    changedPaths.some((path) => inScope(path) || path === args.recorded);
  if (discovered.length === 0 && !needsReport)
    return importRefusals.length > 0 ? 1 : 0;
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
    const decodedRecorded = decodeStrict(readFileSync(recordedFullPath));
    if (decodedRecorded.kind === "not-utf8") {
      writeStderr(
        `${formatRefusalLine({
          kind: "invalid-recorded",
          cause: `${args.recorded} is not valid UTF-8 (${decodedRecorded.cause.message}).`,
          repair: `restore valid UTF-8 JSON in ${args.recorded}, then run bun run ${CHECK_NAME} again.`,
        })}\n`,
      );
      return 1;
    }
    const parsedRecorded = parseRecordedInProcessFunctions(
      decodedRecorded.text,
      args.recorded,
    );
    if (parsedRecorded.kind === "invalid") {
      writeStderr(
        `${formatRefusalLine({
          kind: "invalid-recorded",
          cause: `${parsedRecorded.cause}.`,
          repair: `restore the expected shape in ${args.recorded}, then run bun run ${CHECK_NAME} again.`,
        })}\n`,
      );
      return 1;
    }
    recorded = parsedRecorded.files;
  }
  const basePaths = new Set(
    gitPathList(git, ["ls-tree", "-r", "--name-only", mergeBase]),
  );
  const rerun = `bun run ${CHECK_NAME}`;
  const owned = templateOwnedPaths(args.root, rerun);
  const refusals = judgeInProcessFunctions({
    coverage: loaded.coverage,
    recorded,
    changedPaths,
    basePaths,
    fileExists: (path) => isRegularFile(args.root, path),
    leavesNoRuntimeCode: (path) => leavesNoRuntimeCode(args.root, path),
    recordedPath: args.recorded,
    templateOwned: new Set(owned.keys()),
    inScope,
    templateSource: (paths) =>
      templateSourceFiles({
        root: args.root,
        owned,
        paths,
        rerun,
        env,
        source: options.templateRepository,
      }),
  });
  for (const refusal of refusals)
    writeStderr(`${formatRefusalLine(refusal)}\n`);
  return refusals.length + importRefusals.length > 0 ? 1 : 0;
}

export const inProcessFunctionsRecordedList = {
  ...reportRecordedList,
  admittedAtBase: (root: string, base: string) => {
    const git = branchGit({
      root,
      base,
      rerun: "bun run check:names --against <base>",
    });
    const basePaths = new Set(
      gitPathList(git, ["ls-tree", "-r", "--name-only", base]),
    );
    const owned = templateOwnedPaths(root, `bun run ${CHECK_NAME}`);
    return (
      entry: {
        readonly identity: string;
        readonly size: number;
        readonly path?: string;
      },
      before: ReadonlyMap<string, unknown>,
    ): boolean =>
      entry.size === ABSENT_ENTRY_SIZE &&
      entry.path !== undefined &&
      !before.has(entry.identity) &&
      !basePaths.has(entry.path) &&
      owned.has(entry.path);
  },
};

if (import.meta.main)
  await runEntry(
    entryRefusalOf(CHECK_NAME, IN_PROCESS_DOCS_URL),
    runCheckInProcessFunctions,
  );
