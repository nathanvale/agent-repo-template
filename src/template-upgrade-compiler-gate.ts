import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TemplateUpgradeGateProblemEntry } from "./template-upgrade-fallow-gate.ts";
import type { TemplateUpgradeGateProblem } from "./template-upgrade-gates.ts";

export type CompilerDiagnosticPath = "structured" | "text";

export interface CompilerDiagnosticChainLink {
  readonly text: string;
  readonly depth: number;
}

export interface CompilerDiagnosticLink {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly text: string;
  readonly chain: readonly CompilerDiagnosticChainLink[];
}

export interface CompilerDiagnostic {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly code: string;
  readonly text: string;
  readonly chain: readonly CompilerDiagnosticChainLink[];
  readonly related: readonly CompilerDiagnosticLink[];
}

export interface CompilerRawDiagnostic {
  readonly fileName?: string | undefined;
  readonly startPosition?:
    | { readonly line: number; readonly character: number }
    | undefined;
  readonly code: number;
  readonly category: number;
  readonly source?: string | undefined;
  readonly text: string;
  readonly messageChain?: readonly CompilerRawDiagnostic[] | undefined;
  readonly relatedInformation?: readonly CompilerRawDiagnostic[] | undefined;
}

interface CompilerAsyncProgram {
  getConfigFileParsingDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
  getSyntacticDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
  getBindDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
  getSemanticDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
  getGlobalDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
  getProgramDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
}

interface CompilerAsyncSnapshot {
  getProjects(): readonly { readonly program: CompilerAsyncProgram }[];
  dispose(): Promise<void>;
}

interface CompilerAsyncSession {
  createSnapshot(params: {
    readonly openProjects: readonly string[];
  }): Promise<CompilerAsyncSnapshot>;
  close(): Promise<void>;
}

export interface CompilerAsyncModule {
  readonly API: new (options: {
    readonly cwd: string;
  }) => {
    createSnapshot(params: {
      readonly openProjects: readonly string[];
    }): Promise<{
      getProjects(): readonly {
        readonly program: {
          getConfigFileParsingDiagnostics(): Promise<
            readonly CompilerRawDiagnostic[]
          >;
          getSyntacticDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
          getBindDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
          getSemanticDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
          getGlobalDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
          getProgramDiagnostics(): Promise<readonly CompilerRawDiagnostic[]>;
        };
      }[];
      dispose(): Promise<void>;
    }>;
    close(): Promise<void>;
  };
}

export interface CompilerDiagnosticReaderOptions {
  readonly loadModule?: () => Promise<CompilerAsyncModule | undefined>;
  readonly timeoutMilliseconds?: number;
}

const DEFAULT_COMPILER_TIMEOUT_MILLISECONDS = 15_000;
const DIAGNOSTIC_CATEGORY_ERROR = 1;
const ASYNC_API_SPECIFIERS: readonly string[] = [
  "@typescript/native/async",
  "typescript/async",
];
const TSC_ERROR_PATTERN =
  /^([^\s(][^(\n]*)\((\d+),(\d+)\):\s+error\s+(TS\d+):\s+(.+)$/gm;
const TSC_ANY_ERROR_PATTERN = /:\s+error\s+TS\d+:/g;

function isCompilerAsyncModule(value: unknown): value is CompilerAsyncModule {
  if (typeof value !== "object" || value === null) return false;
  if (!Object.hasOwn(value, "API")) return false;
  return typeof Reflect.get(value, "API") === "function";
}

async function loadDefaultCompilerAsyncModule(): Promise<
  CompilerAsyncModule | undefined
> {
  for (const specifier of ASYNC_API_SPECIFIERS) {
    try {
      const loaded: unknown = await import(specifier);
      if (isCompilerAsyncModule(loaded)) {
        return loaded;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function collectMessageChain(
  items: readonly CompilerRawDiagnostic[] | undefined,
  depth = 1,
): CompilerDiagnosticChainLink[] {
  if (items === undefined || items.length === 0) return [];
  const links: CompilerDiagnosticChainLink[] = [];
  for (const item of items) {
    const text = item.text.trim();
    if (text !== "") {
      links.push(Object.freeze({ text, depth }));
    }
    links.push(...collectMessageChain(item.messageChain, depth + 1));
  }
  return links;
}

function diagnosticLocation(
  item: CompilerRawDiagnostic,
  normalizePath: (rawPath: string) => string,
): { readonly file: string; readonly line: number; readonly column: number } {
  return {
    file: item.fileName === undefined ? "" : normalizePath(item.fileName),
    line: item.startPosition === undefined ? 0 : item.startPosition.line + 1,
    column:
      item.startPosition === undefined ? 0 : item.startPosition.character + 1,
  };
}

function mapRelatedDiagnostic(
  item: CompilerRawDiagnostic,
  normalizePath: (rawPath: string) => string,
): CompilerDiagnosticLink {
  const location = diagnosticLocation(item, normalizePath);
  return Object.freeze({
    ...location,
    text: item.text.trim(),
    chain: Object.freeze(collectMessageChain(item.messageChain)),
  });
}

function mapDiagnostic(
  item: CompilerRawDiagnostic,
  normalizePath: (rawPath: string) => string,
): CompilerDiagnostic {
  const location = diagnosticLocation(item, normalizePath);
  const prefix =
    item.source !== undefined && item.source !== "" ? item.source : "TS";
  const chain = Object.freeze(collectMessageChain(item.messageChain));
  const related = Object.freeze(
    (item.relatedInformation ?? []).map((entry) =>
      mapRelatedDiagnostic(entry, normalizePath),
    ),
  );
  return Object.freeze({
    ...location,
    code: `${prefix}${item.code}`,
    text: item.text.trim(),
    chain,
    related,
  });
}

function diagnosticKey(diagnostic: CompilerDiagnostic): string {
  return `${diagnostic.file}:${diagnostic.line}:${diagnostic.column}:${diagnostic.code}:${diagnostic.text}`;
}

async function disposeQuietly(
  snapshot: CompilerAsyncSnapshot | undefined,
): Promise<void> {
  if (snapshot === undefined) return;
  try {
    await snapshot.dispose();
  } catch {
    return;
  }
}

async function closeQuietly(
  session: CompilerAsyncSession | undefined,
): Promise<void> {
  if (session === undefined) return;
  try {
    await session.close();
  } catch {
    return;
  }
}

async function collectProjectDiagnostics(
  program: CompilerAsyncProgram,
  normalizePath: (rawPath: string) => string,
): Promise<readonly CompilerDiagnostic[]> {
  const groups = await Promise.all([
    program.getConfigFileParsingDiagnostics(),
    program.getSyntacticDiagnostics(),
    program.getBindDiagnostics(),
    program.getSemanticDiagnostics(),
    program.getGlobalDiagnostics(),
    program.getProgramDiagnostics(),
  ]);
  const seen = new Set<string>();
  const diagnostics: CompilerDiagnostic[] = [];
  for (const group of groups) {
    for (const raw of group) {
      if (raw.category !== DIAGNOSTIC_CATEGORY_ERROR) continue;
      const mapped = mapDiagnostic(raw, normalizePath);
      const key = diagnosticKey(mapped);
      if (seen.has(key)) continue;
      seen.add(key);
      diagnostics.push(mapped);
    }
  }
  return Object.freeze(diagnostics);
}

export async function readCompilerDiagnostics(
  worktree: string,
  normalizePath: (rawPath: string) => string,
  options: CompilerDiagnosticReaderOptions = {},
): Promise<readonly CompilerDiagnostic[] | undefined> {
  const configPath = join(worktree, "tsconfig.json");
  if (!existsSync(configPath)) return undefined;

  const timeoutMilliseconds =
    options.timeoutMilliseconds ?? DEFAULT_COMPILER_TIMEOUT_MILLISECONDS;
  const loadModule = options.loadModule ?? loadDefaultCompilerAsyncModule;

  let session: CompilerAsyncSession | undefined;
  let snapshot: CompilerAsyncSnapshot | undefined;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = async () => {
    const currentSnapshot = snapshot;
    const currentSession = session;
    snapshot = undefined;
    session = undefined;
    await disposeQuietly(currentSnapshot);
    await closeQuietly(currentSession);
  };

  const work = (async (): Promise<
    readonly CompilerDiagnostic[] | undefined
  > => {
    try {
      const apiModule = await loadModule();
      if (apiModule === undefined || settled) return undefined;
      session = new apiModule.API({ cwd: worktree });
      snapshot = await session.createSnapshot({ openProjects: [configPath] });
      if (settled) return undefined;
      const entry = snapshot.getProjects()[0];
      if (entry === undefined) return undefined;
      return await collectProjectDiagnostics(entry.program, normalizePath);
    } catch {
      return undefined;
    } finally {
      await cleanup();
    }
  })();

  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      settled = true;
      void cleanup();
      resolve(undefined);
    }, timeoutMilliseconds);
  });

  try {
    const result = await Promise.race([work, timeout]);
    settled = true;
    return result;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function parseCompilerTextProblems(
  checkOutput: string,
  normalizePath: (rawPath: string) => string,
): readonly TemplateUpgradeGateProblem[] | undefined {
  const allErrors = checkOutput.match(TSC_ANY_ERROR_PATTERN) ?? [];
  const problems: TemplateUpgradeGateProblem[] = [];
  TSC_ERROR_PATTERN.lastIndex = 0;
  let match = TSC_ERROR_PATTERN.exec(checkOutput);
  while (match !== null) {
    const filePath = normalizePath(match[1] ?? "");
    const lineNumber = match[2] ?? "";
    const code = match[4] ?? "TS";
    const message = (match[5] ?? "").trim();
    problems.push(
      Object.freeze({
        gate: "typecheck",
        code,
        path: filePath,
        message: `line ${lineNumber}: ${message}`,
      }),
    );
    match = TSC_ERROR_PATTERN.exec(checkOutput);
  }
  return problems.length > 0 && problems.length === allErrors.length
    ? Object.freeze(problems)
    : undefined;
}

function formatDiagnosticLocation(
  file: string,
  line: number,
  column: number,
): string {
  if (file !== "" && line > 0) return `${file}(${line},${column}): `;
  return file !== "" ? `${file}: ` : "";
}

function formatChainAndRelatedLines(
  chain: readonly CompilerDiagnosticChainLink[],
  related: readonly CompilerDiagnosticLink[],
): string[] {
  const lines: string[] = [];
  for (const link of chain) {
    lines.push(`${"  ".repeat(link.depth)}${link.text}`);
  }
  for (const entry of related) {
    const location = formatDiagnosticLocation(
      entry.file,
      entry.line,
      entry.column,
    );
    lines.push(`  ${location}${entry.text}`);
    for (const link of entry.chain) {
      lines.push(`${"  ".repeat(link.depth + 1)}${link.text}`);
    }
  }
  return lines;
}

export function formatCompilerGateRepair(
  worktree: string,
  diagnostics?: readonly CompilerDiagnostic[],
): string {
  const base = `Fix the listed TypeScript errors in ${worktree}, then rerun the same upgrade apply command.`;
  if (diagnostics === undefined || diagnostics.length === 0) {
    return base;
  }
  const details = diagnostics
    .map((diagnostic) => formatCompilerDiagnosticForRepair(diagnostic))
    .join("\n");
  return `${base}\n${details}`;
}

function formatCompilerDiagnosticForRepair(
  diagnostic: CompilerDiagnostic,
): string {
  const location = formatDiagnosticLocation(
    diagnostic.file,
    diagnostic.line,
    diagnostic.column,
  );
  const header = `${location}error ${diagnostic.code}: ${diagnostic.text}`;
  const continuation = formatChainAndRelatedLines(
    diagnostic.chain,
    diagnostic.related,
  );
  return continuation.length === 0
    ? header
    : `${header}\n${continuation.join("\n")}`;
}

function compilerDiagnosticsToProblemEntries(
  diagnostics: readonly CompilerDiagnostic[],
): readonly TemplateUpgradeGateProblemEntry[] {
  return Object.freeze(
    diagnostics.map((diagnostic) => {
      const firstLine =
        diagnostic.line > 0
          ? `line ${diagnostic.line}: ${diagnostic.text}`
          : diagnostic.text;
      const continuation = formatChainAndRelatedLines(
        diagnostic.chain,
        diagnostic.related,
      );
      const message =
        continuation.length === 0
          ? firstLine
          : `${firstLine}\n${continuation.join("\n")}`;
      const problem = Object.freeze({
        gate: "typecheck" as const,
        code: diagnostic.code,
        path: diagnostic.file,
        message,
      });
      return {
        problem,
        paths: diagnostic.file === "" ? [] : [diagnostic.file],
      };
    }),
  );
}

const TYPECHECK_SCRIPT_FAILURE_PATTERN =
  /error:\s+script\s+"typecheck"\s+exited\s+with\s+code\b/;
const TSC_ERROR_OUTPUT_PATTERN = /\berror\s+TS\d+:/;
const TEXT_PROBLEM_LINE_PATTERN = /^line (\d+):/;

function hasTypecheckFailureOutput(checkOutput: string): boolean {
  const plain = Bun.stripANSI(checkOutput);
  return (
    TYPECHECK_SCRIPT_FAILURE_PATTERN.test(plain) ||
    TSC_ERROR_OUTPUT_PATTERN.test(plain)
  );
}

function structuredMatchesTextProblems(
  structured: readonly CompilerDiagnostic[],
  fallback: readonly TemplateUpgradeGateProblem[],
): boolean {
  if (structured.length !== fallback.length) return false;
  const structuredKeys = structured
    .map((item) => `${item.file}\0${item.line}\0${item.code}`)
    .sort();
  const fallbackKeys = fallback
    .map((item) => {
      const line = TEXT_PROBLEM_LINE_PATTERN.exec(item.message)?.[1] ?? "0";
      return `${item.path}\0${line}\0${item.code}`;
    })
    .sort();
  return structuredKeys.every((key, index) => key === fallbackKeys[index]);
}

export async function parseCompilerGateProblemsAsync(options: {
  readonly output: string;
  readonly worktree: string;
  readonly normalizePath: (rawPath: string) => string;
  readonly compilerReader?: CompilerDiagnosticReaderOptions | undefined;
}): Promise<
  | {
      readonly entries: readonly TemplateUpgradeGateProblemEntry[];
      readonly diagnosticPath: CompilerDiagnosticPath;
      readonly structuredDiagnostics?: readonly CompilerDiagnostic[];
    }
  | undefined
> {
  if (!hasTypecheckFailureOutput(options.output)) return undefined;
  const structured = await readCompilerDiagnostics(
    options.worktree,
    options.normalizePath,
    options.compilerReader,
  );
  const fallback = parseCompilerTextProblems(
    options.output,
    options.normalizePath,
  );
  if (
    structured !== undefined &&
    structured.length > 0 &&
    (fallback === undefined ||
      structuredMatchesTextProblems(structured, fallback))
  ) {
    return {
      entries: compilerDiagnosticsToProblemEntries(structured),
      diagnosticPath: "structured",
      structuredDiagnostics: structured,
    };
  }
  if (fallback === undefined) return undefined;
  return {
    entries: fallback.map((problem) => ({
      problem,
      paths: problem.path === "" ? [] : [problem.path],
    })),
    diagnosticPath: "text",
  };
}
