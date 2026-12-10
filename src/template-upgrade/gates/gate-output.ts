import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseCompilerTextProblems } from "./compiler-gate.ts";
import { listWorktreePackages } from "../workspace-packages.ts";
import {
  fallowGateScope,
  parseFallowGateProblems,
  type TemplateUpgradeGateProblemEntry,
} from "./fallow-gate.ts";
import type {
  TemplateUpgradeGateName,
  TemplateUpgradeGateProblem,
} from "./gates.ts";
import { parseAgentEslintProblems } from "./lint-output.ts";

const ESLINT_PROBLEM_PATTERN =
  /^\s+(\d+):(\d+)\s+error\s+(.+?)\s{2,}([\w@/-]+)\s*$/;
const ESLINT_SUMMARY_PATTERN =
  /^✖\s+\d+\s+problems?\s+\((\d+)\s+errors?,\s+\d+\s+warnings?\)/m;
const BIOME_FORMAT_PATTERN = /^([^\s]+)\s+format\s+━+/gm;
const BIOME_ERROR_SUMMARY_PATTERN = /^Found\s+(\d+)\s+errors?\./m;
const CRASH_OR_NON_GATE_PATTERNS: readonly RegExp[] = [
  /Oops! Something went wrong!/,
  /error:\s+script\s+"test"\s+exited\s+with\s+code/,
  /did not finish within \d+ (?:ms|seconds?)/,
  /Segmentation fault/i,
  /\bFATAL ERROR\b/,
  /\bUnhandledPromiseRejection\b/,
  /\bERR_MODULE_NOT_FOUND\b/,
  /^thread '[^']+' panicked/m,
  /^(?:SyntaxError|ReferenceError|TypeError|RangeError):/m,
];

function resolveRealPath(target: string): string {
  const resolved = resolve(target);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function normalizeWorktreePath(
  worktree: string,
  rawPath: string,
): string {
  const trimmed = rawPath.trim().replaceAll("\\", "/");
  if (trimmed === "" || !isAbsolute(trimmed)) {
    return trimmed.replace(/^\.\//, "");
  }
  const resolvedWorktree = resolve(worktree);
  const realWorktree = resolveRealPath(worktree);
  const resolvedFile = resolve(trimmed);
  const realFile = resolveRealPath(trimmed);
  const candidate = realFile.startsWith(`${realWorktree}/`)
    ? relative(realWorktree, realFile)
    : relative(resolvedWorktree, resolvedFile);
  return candidate.replaceAll("\\", "/").replace(/^\.\//, "");
}

function isEslintPathHeader(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  return (
    trimmed !== "" &&
    !rawLine.startsWith(" ") &&
    !trimmed.startsWith("$") &&
    !trimmed.startsWith("✖") &&
    !trimmed.startsWith("error:")
  );
}

function parseEslintProblemLine(
  rawLine: string,
  currentPath: string | undefined,
): TemplateUpgradeGateProblem | undefined {
  if (currentPath === undefined) return undefined;
  const match = ESLINT_PROBLEM_PATTERN.exec(rawLine);
  if (match === null) return undefined;
  return Object.freeze({
    gate: "lint",
    code: match[4] ?? "lint",
    path: currentPath,
    message: `line ${match[1] ?? ""}: ${match[3] ?? ""}`,
  });
}

function parseEslintProblems(
  checkOutput: string,
  worktree: string,
): readonly TemplateUpgradeGateProblem[] | undefined {
  const summaryMatch = ESLINT_SUMMARY_PATTERN.exec(checkOutput);
  if (summaryMatch === null)
    return parseAgentEslintProblems(checkOutput, (rawPath) =>
      normalizeWorktreePath(worktree, rawPath),
    );
  const expectedErrors = Number.parseInt(summaryMatch[1] ?? "0", 10);
  const problems: TemplateUpgradeGateProblem[] = [];
  let currentPath: string | undefined;
  for (const rawLine of checkOutput.split(/\r?\n/)) {
    const problem = parseEslintProblemLine(rawLine, currentPath);
    if (problem !== undefined) {
      problems.push(problem);
    } else if (isEslintPathHeader(rawLine)) {
      currentPath = normalizeWorktreePath(worktree, rawLine.trim());
    }
  }
  return problems.length > 0 && problems.length === expectedErrors
    ? Object.freeze(problems)
    : undefined;
}

function parseTypecheckProblems(
  checkOutput: string,
  worktree: string,
): readonly TemplateUpgradeGateProblem[] | undefined {
  return parseCompilerTextProblems(checkOutput, (rawPath) =>
    normalizeWorktreePath(worktree, rawPath),
  );
}

function parseFormatProblems(
  checkOutput: string,
  worktree: string,
): readonly TemplateUpgradeGateProblem[] | undefined {
  const summaryMatch = BIOME_ERROR_SUMMARY_PATTERN.exec(checkOutput);
  if (summaryMatch === null) return undefined;
  const expectedErrors = Number.parseInt(summaryMatch[1] ?? "0", 10);
  const problems: TemplateUpgradeGateProblem[] = [];
  BIOME_FORMAT_PATTERN.lastIndex = 0;
  let match = BIOME_FORMAT_PATTERN.exec(checkOutput);
  while (match !== null) {
    const filePath = normalizeWorktreePath(worktree, match[1] ?? "");
    problems.push(
      Object.freeze({
        gate: "format",
        code: "format",
        path: filePath,
        message: `formatting differs in ${filePath}`,
      }),
    );
    match = BIOME_FORMAT_PATTERN.exec(checkOutput);
  }
  return problems.length > 0 && problems.length === expectedErrors
    ? Object.freeze(problems)
    : undefined;
}

function wrapProblems(
  problems: readonly TemplateUpgradeGateProblem[] | undefined,
): readonly TemplateUpgradeGateProblemEntry[] | undefined {
  return problems?.map((problem) => ({
    problem,
    paths: problem.path === "" ? [] : [problem.path],
  }));
}

export function isGateExitCode(
  gate: TemplateUpgradeGateName,
  exitCode: number | null,
  timedOut: boolean,
  signalCode: string | null,
): boolean {
  if (timedOut || signalCode !== null || exitCode === null) return false;
  if (exitCode <= 0 || exitCode >= 128) return false;
  if (gate === "typecheck") return exitCode === 1 || exitCode === 2;
  return exitCode === 1;
}

export function isNonGateFailureOutput(checkCommandOutput: string): boolean {
  return CRASH_OR_NON_GATE_PATTERNS.some((pattern) =>
    pattern.test(checkCommandOutput),
  );
}

function fallowScopePackages(worktree: string): readonly string[] {
  try {
    return listWorktreePackages({
      worktree,
      repository: worktree,
      allowConflictFallback: false,
      env: process.env,
    });
  } catch {
    return ["."];
  }
}

function parseGateProblemsByKind(
  gate: TemplateUpgradeGateName,
  output: string,
  worktree: string,
): readonly TemplateUpgradeGateProblemEntry[] | undefined {
  if (gate === "lint")
    return wrapProblems(parseEslintProblems(output, worktree));
  if (gate === "format")
    return wrapProblems(parseFormatProblems(output, worktree));
  if (gate === "typecheck")
    return wrapProblems(parseTypecheckProblems(output, worktree));
  return parseFallowGateProblems(
    output,
    (rawPath) => normalizeWorktreePath(worktree, rawPath),
    fallowGateScope(fallowScopePackages(worktree)),
  );
}

export function parseTemplateUpgradeGateRun(options: {
  readonly gate: TemplateUpgradeGateName;
  readonly output: string;
  readonly worktree: string;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly signalCode: string | null;
}): readonly TemplateUpgradeGateProblemEntry[] | undefined {
  if (isNonGateFailureOutput(options.output)) return undefined;
  if (
    !isGateExitCode(
      options.gate,
      options.exitCode,
      options.timedOut,
      options.signalCode,
    )
  ) {
    return undefined;
  }
  return parseGateProblemsByKind(
    options.gate,
    options.output,
    options.worktree,
  );
}
