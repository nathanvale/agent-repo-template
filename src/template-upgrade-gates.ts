import {
  formatCompilerGateRepair,
  parseCompilerGateProblemsAsync,
  type CompilerDiagnostic,
  type CompilerDiagnosticPath,
  type CompilerDiagnosticReaderOptions,
} from "./template-upgrade-compiler-gate.ts";
import type { TemplateUpgradeGateProblemEntry } from "./template-upgrade-fallow-gate.ts";
import {
  isGateExitCode,
  isNonGateFailureOutput,
  normalizeWorktreePath,
  parseTemplateUpgradeGateRun,
} from "./template-upgrade-gate-output.ts";
import type { PackageDependencyChange } from "./template-upgrade-json-merge.ts";
import type { TemplateUpgradeRow } from "./template-upgrade-merge.ts";

export { parseTemplateUpgradeGateRun };
export type {
  CompilerDiagnostic,
  CompilerDiagnosticPath,
  CompilerDiagnosticReaderOptions,
};

export type TemplateUpgradeGateName =
  | "fallow"
  | "lint"
  | "typecheck"
  | "format";

export interface TemplateUpgradeGateProblem {
  readonly gate: TemplateUpgradeGateName;
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

export interface TemplateUpgradeGateResult {
  readonly gate: TemplateUpgradeGateName;
  readonly gateFiles: readonly string[];
  readonly problems: readonly TemplateUpgradeGateProblem[];
  readonly repair: string;
  readonly diagnosticPath?: CompilerDiagnosticPath;
}

export interface TemplateUpgradeGateMatch {
  readonly gate: TemplateUpgradeGateName;
  readonly gateFiles: readonly string[];
  readonly problems: readonly TemplateUpgradeGateProblem[];
  readonly diagnosticPath?: CompilerDiagnosticPath;
  readonly structuredDiagnostics?: readonly CompilerDiagnostic[];
}

const FALLOW_CONFIG_FILES = new Set([
  ".fallowrc.json",
  ".fallowrc.jsonc",
  "fallow.toml",
  ".fallow.toml",
]);

const FALLOW_PACKAGES = new Set([
  "fallow",
  "fallow-type-aware",
  "typescript",
  "@typescript/native",
]);

const TYPECHECK_PACKAGES = new Set(["typescript", "@typescript/native"]);
const FORMAT_PACKAGES = new Set(["@biomejs/biome"]);
const TSCONFIG_PATTERN = /^tsconfig(?:\.[^/]+)?\.json$/;

const GATE_PACKAGE_SCRIPTS: Readonly<
  Record<TemplateUpgradeGateName, readonly string[]>
> = {
  lint: ["lint"],
  format: ["format:check"],
  typecheck: ["typecheck"],
  fallow: ["quality:fallow", "quality:fallow:record-hits"],
};

function isChangedRow(row: TemplateUpgradeRow): boolean {
  return row.outcome !== "untouched" && row.outcome !== "already-applied";
}

function isTsconfigPath(path: string): boolean {
  return TSCONFIG_PATTERN.test(path);
}

function isFallowConfigPath(path: string): boolean {
  return FALLOW_CONFIG_FILES.has(path);
}

function isLintGatePath(path: string): boolean {
  return (
    path === "eslint.config.mjs" ||
    path === "recorded-hits/eslint-suppressions.json" ||
    (path.startsWith("config/") && path.endsWith(".mjs"))
  );
}

export function isFallowGatePath(path: string): boolean {
  return isFallowConfigPath(path) || isTsconfigPath(path);
}

export function fallowPackageChange(
  changes: readonly PackageDependencyChange[],
): boolean {
  return changes.some((change) => FALLOW_PACKAGES.has(change.packageName));
}

const LOOSE_SOURCE_RULE = "repository/no-loose-source-with-subjects";

function repairForGate(
  gate: TemplateUpgradeGateName,
  worktree: string,
  problems: readonly TemplateUpgradeGateProblem[],
  structuredDiagnostics?: readonly CompilerDiagnostic[],
): string {
  if (gate === "fallow") {
    return `Fix the listed problems in ${worktree} so existing code satisfies the gate, then rerun the same upgrade apply command. Only if you intentionally choose to defer paying down pre-existing Fallow findings (never to hide new mistakes), run bun run quality:fallow:record-hits in ${worktree} to record every current Fallow finding into recorded-hits/fallow-*.json so only newer findings fail; the hosted baseline-growth check will still require those recorded hits to be explicitly accepted or paid down on the upgrade pull request.`;
  }
  if (gate === "lint") {
    const looseSource = problems.some(
      (problem) => problem.code === LOOSE_SOURCE_RULE,
    )
      ? " Move each loose file in src/ into a subject folder (src/<subject>/) or src/shared/."
      : "";
    return `Fix the listed lint problems in ${worktree} (recording Fallow hits does not silence ESLint), then rerun the same upgrade apply command.${looseSource}`;
  }
  if (gate === "typecheck") {
    return formatCompilerGateRepair(worktree, structuredDiagnostics);
  }
  return `Run bun run format in ${worktree} to update formatting, then rerun the same upgrade apply command.`;
}

export function readPackageScriptMap(
  text: string | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return undefined;
    }
    const scripts: unknown = Reflect.get(parsed, "scripts");
    if (
      typeof scripts !== "object" ||
      scripts === null ||
      Array.isArray(scripts)
    ) {
      return undefined;
    }
    return Object.fromEntries(Object.entries(scripts));
  } catch {
    return undefined;
  }
}

function packageScriptChanged(
  beforeScripts: Readonly<Record<string, unknown>> | undefined,
  afterScripts: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
): boolean {
  if (beforeScripts === undefined || afterScripts === undefined) return false;
  return keys.some((key) => beforeScripts[key] !== afterScripts[key]);
}

function changedGateFilesByKind(
  rows: readonly TemplateUpgradeRow[],
  dependencyChanges: readonly PackageDependencyChange[],
  beforePackage?: string,
  afterPackage?: string,
) {
  const changed = rows.filter(isChangedRow);
  const beforeScripts = readPackageScriptMap(beforePackage);
  const afterScripts = readPackageScriptMap(afterPackage);
  const addPackage = (list: string[], condition: boolean) => {
    if (condition && !list.includes("package.json")) list.push("package.json");
  };
  const fallow = changed
    .map((row) => row.path)
    .filter((path) => isFallowGatePath(path));
  addPackage(
    fallow,
    fallowPackageChange(dependencyChanges) ||
      packageScriptChanged(
        beforeScripts,
        afterScripts,
        GATE_PACKAGE_SCRIPTS.fallow,
      ),
  );
  const lint = changed
    .map((row) => row.path)
    .filter((path) => isLintGatePath(path));
  addPackage(
    lint,
    packageScriptChanged(
      beforeScripts,
      afterScripts,
      GATE_PACKAGE_SCRIPTS.lint,
    ),
  );
  const typecheck = changed
    .map((row) => row.path)
    .filter((path) => isTsconfigPath(path));
  addPackage(
    typecheck,
    dependencyChanges.some((change) =>
      TYPECHECK_PACKAGES.has(change.packageName),
    ) ||
      packageScriptChanged(
        beforeScripts,
        afterScripts,
        GATE_PACKAGE_SCRIPTS.typecheck,
      ),
  );
  const format: string[] = changed
    .map((row) => row.path)
    .filter((path) => path === "biome.json");
  addPackage(
    format,
    dependencyChanges.some((change) =>
      FORMAT_PACKAGES.has(change.packageName),
    ) ||
      packageScriptChanged(
        beforeScripts,
        afterScripts,
        GATE_PACKAGE_SCRIPTS.format,
      ),
  );
  return { fallow, lint, typecheck, format };
}

function excludedNonRepositoryPaths(
  rows: readonly TemplateUpgradeRow[],
): ReadonlySet<string> {
  return new Set(
    rows
      .filter(
        (row) =>
          row.ownerLabel === "template" ||
          row.ownerLabel === "generated" ||
          (row.ownerLabel === "shared" && isChangedRow(row)),
      )
      .map((row) => row.path),
  );
}

function matchesPredatedProblem(
  problem: TemplateUpgradeGateProblem,
  predated: readonly TemplateUpgradeGateProblem[],
): boolean {
  return predated.some(
    (item) =>
      item.gate === problem.gate &&
      item.code === problem.code &&
      item.path === problem.path &&
      (problem.gate !== "fallow" || item.message === problem.message),
  );
}

function allProblemsPredate(
  problems: readonly TemplateUpgradeGateProblem[],
  predated: readonly TemplateUpgradeGateProblem[] | undefined,
): boolean {
  if (predated === undefined || predated.length === 0) return false;
  return problems.every((problem) => matchesPredatedProblem(problem, predated));
}

export type TemplateUpgradeGateFailureInput = {
  readonly rows: readonly TemplateUpgradeRow[];
  readonly dependencyChanges: readonly PackageDependencyChange[];
  readonly checkCommandOutput: string;
  readonly worktree: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly signalCode: string | null;
  readonly beforePackage?: string | undefined;
  readonly afterPackage?: string | undefined;
};

function changedGateOrder(
  options: TemplateUpgradeGateFailureInput,
): readonly (readonly [TemplateUpgradeGateName, readonly string[]])[] {
  const gates = changedGateFilesByKind(
    options.rows,
    options.dependencyChanges,
    options.beforePackage,
    options.afterPackage,
  );
  return [
    ["lint", gates.lint],
    ["format", gates.format],
    ["typecheck", gates.typecheck],
    ["fallow", gates.fallow],
  ];
}

function buildGateMatch(
  gate: TemplateUpgradeGateName,
  changedFiles: readonly string[],
  entries: readonly TemplateUpgradeGateProblemEntry[],
  excludedPaths: ReadonlySet<string>,
  extra?: {
    readonly diagnosticPath?: CompilerDiagnosticPath;
    readonly structuredDiagnostics?: readonly CompilerDiagnostic[];
  },
): TemplateUpgradeGateMatch | undefined {
  if (
    entries.some((entry) => entry.paths.some((path) => excludedPaths.has(path)))
  ) {
    return undefined;
  }
  return {
    gate,
    gateFiles: Object.freeze([...changedFiles]),
    problems: Object.freeze(entries.map((entry) => entry.problem)),
    ...(extra?.diagnosticPath === undefined
      ? {}
      : { diagnosticPath: extra.diagnosticPath }),
    ...(extra?.structuredDiagnostics === undefined
      ? {}
      : { structuredDiagnostics: extra.structuredDiagnostics }),
  };
}

function parseGateRunText(
  gate: TemplateUpgradeGateName,
  options: TemplateUpgradeGateFailureInput,
): readonly TemplateUpgradeGateProblemEntry[] | undefined {
  return parseTemplateUpgradeGateRun({
    gate,
    output: options.checkCommandOutput,
    worktree: options.worktree,
    exitCode: options.exitCode,
    timedOut: options.timedOut,
    signalCode: options.signalCode,
  });
}

function matchTemplateUpgradeGateFailure(
  options: TemplateUpgradeGateFailureInput,
): TemplateUpgradeGateMatch | undefined {
  if (isNonGateFailureOutput(options.checkCommandOutput)) return undefined;
  const excludedPaths = excludedNonRepositoryPaths(options.rows);
  for (const [gate, changedFiles] of changedGateOrder(options)) {
    if (changedFiles.length === 0) continue;
    const parsed = parseGateRunText(gate, options);
    if (parsed === undefined) continue;
    return buildGateMatch(gate, changedFiles, parsed, excludedPaths);
  }
  return undefined;
}

export function classifyTemplateUpgradeGateFailure(
  options: TemplateUpgradeGateFailureInput & {
    readonly predatedProblems?:
      | readonly TemplateUpgradeGateProblem[]
      | undefined;
  },
): TemplateUpgradeGateResult | undefined {
  const matched = matchTemplateUpgradeGateFailure(options);
  if (matched === undefined) return undefined;
  return classifyTemplateUpgradeGateMatch(
    matched.gate === "typecheck"
      ? { ...matched, diagnosticPath: "text" }
      : matched,
    options.worktree,
    options.predatedProblems,
  );
}

async function matchTypecheckGateAsync(
  changedFiles: readonly string[],
  excludedPaths: ReadonlySet<string>,
  options: TemplateUpgradeGateFailureInput & {
    readonly compilerReader?: CompilerDiagnosticReaderOptions | undefined;
  },
): Promise<{
  readonly done: boolean;
  readonly match?: TemplateUpgradeGateMatch;
}> {
  if (
    !isGateExitCode(
      "typecheck",
      options.exitCode,
      options.timedOut,
      options.signalCode,
    )
  ) {
    return { done: false };
  }
  const parsed = await parseCompilerGateProblemsAsync({
    output: options.checkCommandOutput,
    worktree: options.worktree,
    normalizePath: (rawPath) =>
      normalizeWorktreePath(options.worktree, rawPath),
    compilerReader: options.compilerReader,
  });
  if (parsed === undefined) return { done: false };
  const match = buildGateMatch(
    "typecheck",
    changedFiles,
    parsed.entries,
    excludedPaths,
    {
      diagnosticPath: parsed.diagnosticPath,
      ...(parsed.structuredDiagnostics === undefined
        ? {}
        : { structuredDiagnostics: parsed.structuredDiagnostics }),
    },
  );
  return match === undefined ? { done: true } : { done: true, match };
}

export async function matchTemplateUpgradeGateFailureAsync(
  options: TemplateUpgradeGateFailureInput & {
    readonly compilerReader?: CompilerDiagnosticReaderOptions | undefined;
  },
): Promise<TemplateUpgradeGateMatch | undefined> {
  if (isNonGateFailureOutput(options.checkCommandOutput)) return undefined;
  const excludedPaths = excludedNonRepositoryPaths(options.rows);
  for (const [gate, changedFiles] of changedGateOrder(options)) {
    if (changedFiles.length === 0) continue;
    if (gate === "typecheck") {
      const outcome = await matchTypecheckGateAsync(
        changedFiles,
        excludedPaths,
        options,
      );
      if (outcome.done) return outcome.match;
      continue;
    }
    const parsed = parseGateRunText(gate, options);
    if (parsed === undefined) continue;
    return buildGateMatch(gate, changedFiles, parsed, excludedPaths);
  }
  return undefined;
}

export function classifyTemplateUpgradeGateMatch(
  match: TemplateUpgradeGateMatch,
  worktree: string,
  predatedProblems?: readonly TemplateUpgradeGateProblem[],
): TemplateUpgradeGateResult | undefined {
  if (!allProblemsPredate(match.problems, predatedProblems)) {
    return undefined;
  }
  return Object.freeze({
    gate: match.gate,
    gateFiles: match.gateFiles,
    problems: match.problems,
    repair: repairForGate(
      match.gate,
      worktree,
      match.problems,
      match.structuredDiagnostics,
    ),
    ...(match.diagnosticPath === undefined
      ? {}
      : { diagnosticPath: match.diagnosticPath }),
  });
}

export async function classifyTemplateUpgradeGateFailureAsync(
  options: TemplateUpgradeGateFailureInput & {
    readonly predatedProblems?:
      | readonly TemplateUpgradeGateProblem[]
      | undefined;
    readonly compilerReader?: CompilerDiagnosticReaderOptions | undefined;
  },
): Promise<TemplateUpgradeGateResult | undefined> {
  const matched = await matchTemplateUpgradeGateFailureAsync(options);
  if (matched === undefined) return undefined;
  return classifyTemplateUpgradeGateMatch(
    matched,
    options.worktree,
    options.predatedProblems,
  );
}
