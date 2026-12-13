import { isPlainRecord } from "../repository-settings/settings-definition.ts";
import { HOSTED_CHECK_WORKFLOW_FILE } from "../repository-settings/workflow-checks.ts";
import type { TemplateUpgradeRow } from "./merge/merge.ts";

export const HOSTED_CHECK_MISSING_STEP_REPAIR =
  "move the step into the package's test or build task, or into check:static.";

const HOSTED_CHECK_ENTRIES = [
  { script: "check:static", runner: "bun" },
  { script: "check:branch", runner: "bun" },
  { script: "build", runner: "turbo" },
  { script: "test", runner: "turbo" },
] as const;

const LOCAL_ONLY_STEPS: readonly string[] = ["check:skip-branch-gates"];

const HOSTED_CHECK_ENTRY_SCRIPTS: readonly string[] = HOSTED_CHECK_ENTRIES.map(
  (entry) => entry.script,
);

function formatHostedCheckRunSummary(): string {
  const bunScripts = HOSTED_CHECK_ENTRIES.filter(
    (entry) => entry.runner === "bun",
  ).map((entry) => entry.script);
  const turboScripts = HOSTED_CHECK_ENTRIES.filter(
    (entry) => entry.runner === "turbo",
  ).map((entry) => entry.script);
  const parts =
    turboScripts.length > 0
      ? [...bunScripts, `turbo run ${turboScripts.join(" ")}`]
      : bunScripts;
  const last = parts.at(-1);
  return parts.length <= 1 || last === undefined
    ? (last ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${last}`;
}

export const HOSTED_CHECK_RUN_SUMMARY: string = formatHostedCheckRunSummary();

const BUN_BOOLEAN_FLAGS = new Set([
  "--silent",
  "-s",
  "--bun",
  "-b",
  "--if-present",
  "--workspaces",
  "--parallel",
  "--sequential",
  "--no-exit-on-error",
  "--watch",
  "--hot",
  "--smol",
  "--no-clear-screen",
  "--no-env-file",
  "--no-install",
  "--prefer-offline",
  "--prefer-latest",
  "--no-macros",
  "--no-deprecation",
  "--throw-deprecation",
  "--zero-fill-buffers",
  "--preserve-symlinks",
  "--preserve-symlinks-main",
  "--expose-gc",
]);

const BUN_VALUE_FLAGS = new Set([
  "--config",
  "-c",
  "--env-file",
  "--preload",
  "-r",
  "--define",
  "-d",
  "--loader",
  "-L",
  "--conditions",
  "--main-fields",
  "--tsconfig-override",
  "--port",
  "--inspect",
  "--inspect-wait",
  "--inspect-brk",
  "--console-depth",
  "--elide-lines",
  "--shell",
  "--extension-order",
  "--jsx-factory",
  "--jsx-fragment",
  "--jsx-import-source",
  "--jsx-runtime",
  "--origin",
  "--public-path",
  "--target",
  "--user-agent",
  "--max-http-header-size",
  "--dns-result-order",
  "--eval",
  "-e",
  "--print",
  "-p",
]);

const SCRIPT_FILE_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/u;
const ENV_ASSIGNMENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*=/u;
const BUN_WORD_PATTERN = /(?:^|[\s;|&()])bun(?:$|[\s;|&()])/u;

type BunSegmentClassification =
  | { readonly kind: "script"; readonly name: string }
  | { readonly kind: "file" }
  | { readonly kind: "undetermined"; readonly segment: string }
  | { readonly kind: "other" };

export interface HostedCheckMissingStepsInput {
  readonly rows: readonly TemplateUpgradeRow[];
  readonly packageJsonText: string | undefined;
}

function hostedCheckWorkflowChanged(
  rows: readonly TemplateUpgradeRow[],
): boolean {
  const row = rows.find((entry) => entry.path === HOSTED_CHECK_WORKFLOW_FILE);
  return (
    row !== undefined &&
    row.outcome !== "untouched" &&
    row.outcome !== "already-applied" &&
    row.outcome !== "delete" &&
    row.outcome !== "conflict-delete"
  );
}

function parsePackageScripts(
  packageJsonText: string | undefined,
): ReadonlyMap<string, string> {
  if (packageJsonText === undefined) {
    return new Map();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(packageJsonText);
  } catch {
    return new Map();
  }
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.scripts)) {
    return new Map();
  }
  const scripts = new Map<string, string>();
  for (const [key, value] of Object.entries(parsed.scripts)) {
    if (typeof value === "string") {
      scripts.set(key, value);
    }
  }
  return scripts;
}

function isScriptFileTarget(token: string): boolean {
  return (
    token.includes("/") ||
    token.includes("\\") ||
    SCRIPT_FILE_EXTENSION.test(token)
  );
}

function isPackageScriptName(token: string | undefined): token is string {
  return (
    token !== undefined &&
    token !== "" &&
    !token.startsWith("-") &&
    !isScriptFileTarget(token) &&
    !token.includes("$")
  );
}

function shellSeparatorLength(command: string, index: number): number {
  const ch = command[index];
  if (ch === ";" || ch === "\n" || ch === "\r") {
    return 1;
  }
  const next = command[index + 1];
  if (ch === "&" || ch === "|") {
    return next === ch ? 2 : 1;
  }
  return 0;
}

function findClosingQuoteIndex(text: string, startIndex: number): number {
  const quote = text[startIndex];
  for (let index = startIndex + 1; index < text.length; index += 1) {
    if (quote === '"' && text[index] === "\\") {
      index += 1;
      continue;
    }
    if (text[index] === quote) {
      return index;
    }
  }
  return -1;
}

function readQuotedTokenPart(
  text: string,
  startIndex: number,
  endIndex: number,
): string {
  const inner = text.slice(startIndex + 1, endIndex);
  return text[startIndex] === '"' ? inner.replace(/\\(.)/gu, "$1") : inner;
}

function splitShellSegments(command: string): readonly string[] {
  const segments: string[] = [];
  let current = "";
  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index] ?? "";
    if (ch === "'" || ch === '"') {
      const endIndex = findClosingQuoteIndex(command, index);
      if (endIndex === -1) {
        current += command.slice(index);
        break;
      }
      current += command.slice(index, endIndex + 1);
      index = endIndex;
      continue;
    }
    const sepLength = shellSeparatorLength(command, index);
    if (sepLength > 0) {
      segments.push(current);
      current = "";
      index += sepLength - 1;
      continue;
    }
    current += ch;
  }
  segments.push(current);
  return segments;
}

function stripOuterBrackets(segment: string): string {
  let result = segment.trim();
  while (result.length > 0) {
    const first = result[0];
    if (first === "(" || first === "{") {
      result = result.slice(1).trim();
      continue;
    }
    const last = result[result.length - 1];
    if (last === ")" || last === "}") {
      result = result.slice(0, -1).trim();
      continue;
    }
    break;
  }
  return result;
}

function tokenizeSegment(segment: string): readonly string[] | undefined {
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  for (let index = 0; index < segment.length; index += 1) {
    const ch = segment[index] ?? "";
    if (ch === "'" || ch === '"') {
      const endIndex = findClosingQuoteIndex(segment, index);
      if (endIndex === -1) {
        return undefined;
      }
      current += readQuotedTokenPart(segment, index, endIndex);
      inToken = true;
      index = endIndex;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

function skipEnvPrefixes(tokens: readonly string[]): number {
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined || !ENV_ASSIGNMENT_PATTERN.test(token)) {
      break;
    }
    index += 1;
  }
  return index;
}

function isInlineValueFlag(token: string): boolean {
  const equalsIndex = token.indexOf("=");
  return equalsIndex !== -1 && BUN_VALUE_FLAGS.has(token.slice(0, equalsIndex));
}

function skipBunFlags(
  tokens: readonly string[],
  startIndex: number,
): number | undefined {
  let index = startIndex;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined || !token.startsWith("-")) {
      return index;
    }
    if (token === "--") {
      return index + 1;
    }
    if (isInlineValueFlag(token) || BUN_BOOLEAN_FLAGS.has(token)) {
      index += 1;
      continue;
    }
    if (BUN_VALUE_FLAGS.has(token)) {
      if (index + 1 >= tokens.length) {
        return undefined;
      }
      index += 2;
      continue;
    }
    return undefined;
  }
  return index;
}

function segmentMentionsBun(
  segment: string,
  tokens: readonly string[] | undefined,
): boolean {
  if (tokens === undefined) {
    return BUN_WORD_PATTERN.test(segment);
  }
  return tokens.some(
    (token) => token === "bun" || BUN_WORD_PATTERN.test(token),
  );
}

function classifyBunRunTarget(
  tokens: readonly string[],
  runIndex: number,
  stripped: string,
): BunSegmentClassification {
  const targetIndex = skipBunFlags(tokens, runIndex + 1);
  if (targetIndex === undefined) {
    return { kind: "undetermined", segment: stripped };
  }
  const target = tokens[targetIndex];
  if (target !== undefined && isScriptFileTarget(target)) {
    return { kind: "file" };
  }
  if (isPackageScriptName(target)) {
    return { kind: "script", name: target };
  }
  return { kind: "undetermined", segment: stripped };
}

function classifyBunSubcommand(
  tokens: readonly string[],
  subcommandIndex: number,
  stripped: string,
  scripts: ReadonlyMap<string, string>,
): BunSegmentClassification {
  const subcommand = tokens[subcommandIndex];
  if (subcommand === undefined) {
    return { kind: "undetermined", segment: stripped };
  }
  if (subcommand === "run") {
    return classifyBunRunTarget(tokens, subcommandIndex, stripped);
  }
  if (scripts.has(subcommand) && isPackageScriptName(subcommand)) {
    return { kind: "script", name: subcommand };
  }
  if (isScriptFileTarget(subcommand)) {
    return { kind: "file" };
  }
  return { kind: "undetermined", segment: stripped };
}

function classifyBunSegment(
  segment: string,
  scripts: ReadonlyMap<string, string>,
): BunSegmentClassification {
  const stripped = stripOuterBrackets(segment);
  if (stripped === "") {
    return { kind: "other" };
  }
  const tokens = tokenizeSegment(stripped);
  if (!segmentMentionsBun(stripped, tokens)) {
    return { kind: "other" };
  }
  if (tokens === undefined) {
    return { kind: "undetermined", segment: stripped };
  }
  const commandIndex = skipEnvPrefixes(tokens);
  if (tokens[commandIndex] !== "bun") {
    return { kind: "undetermined", segment: stripped };
  }
  const afterPreFlags = skipBunFlags(tokens, commandIndex + 1);
  if (afterPreFlags === undefined) {
    return { kind: "undetermined", segment: stripped };
  }
  return classifyBunSubcommand(tokens, afterPreFlags, stripped, scripts);
}

function parseBunCommandSteps(
  command: string,
  scripts: ReadonlyMap<string, string>,
): readonly BunSegmentClassification[] {
  return splitShellSegments(command).map((segment) =>
    classifyBunSegment(segment, scripts),
  );
}

function collectCoveredSteps(
  scripts: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const covered = new Set<string>([
    ...HOSTED_CHECK_ENTRY_SCRIPTS,
    ...LOCAL_ONLY_STEPS,
  ]);
  const queue = [...HOSTED_CHECK_ENTRY_SCRIPTS];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const body = current === undefined ? undefined : scripts.get(current);
    if (body === undefined) {
      continue;
    }
    for (const step of parseBunCommandSteps(body, scripts)) {
      if (step.kind === "script" && !covered.has(step.name)) {
        covered.add(step.name);
        queue.push(step.name);
      }
    }
  }
  return covered;
}

export function findHostedCheckMissingSteps(
  input: HostedCheckMissingStepsInput,
): readonly string[] {
  if (!hostedCheckWorkflowChanged(input.rows)) {
    return Object.freeze([]);
  }
  const scripts = parsePackageScripts(input.packageJsonText);
  const checkCommand = scripts.get("check");
  if (checkCommand === undefined) {
    return Object.freeze([]);
  }
  const covered = collectCoveredSteps(scripts);
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const step of parseBunCommandSteps(checkCommand, scripts)) {
    switch (step.kind) {
      case "script": {
        if (!covered.has(step.name) && !seen.has(step.name)) {
          seen.add(step.name);
          missing.push(step.name);
        }
        break;
      }
      case "undetermined": {
        const label = `undetermined (${step.segment})`;
        if (!seen.has(label)) {
          seen.add(label);
          missing.push(label);
        }
        break;
      }
      case "file":
      case "other":
        break;
      default: {
        const unhandled: never = step;
        return unhandled;
      }
    }
  }
  return Object.freeze(missing);
}
