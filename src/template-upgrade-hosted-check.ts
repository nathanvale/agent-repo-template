import type { TemplateUpgradeRow } from "./template-upgrade-merge.ts";

export const HOSTED_CHECK_WORKFLOW_PATH = ".github/workflows/ci.yml";

export const HOSTED_CHECK_MISSING_STEP_REPAIR =
  "move the step into the package's test or build task, or into check:static.";

const HOSTED_CHECK_ENTRY_SCRIPTS: readonly string[] = [
  "check:static",
  "build",
  "test",
];

const BUN_RUN_BOOLEAN_FLAGS = new Set([
  "--silent",
  "-s",
  "--bun",
  "-b",
  "--if-present",
]);

const SCRIPT_FILE_EXTENSION = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/u;

export interface HostedCheckMissingStepsInput {
  readonly rows: readonly TemplateUpgradeRow[];
  readonly packageJsonText: string | undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hostedCheckWorkflowChanged(
  rows: readonly TemplateUpgradeRow[],
): boolean {
  const row = rows.find((entry) => entry.path === HOSTED_CHECK_WORKFLOW_PATH);
  return (
    row !== undefined &&
    row.outcome !== "untouched" &&
    row.outcome !== "already-applied" &&
    row.outcome !== "delete"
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

function isPackageScriptName(token: string | undefined): token is string {
  return (
    token !== undefined &&
    token !== "" &&
    !token.startsWith("-") &&
    !token.includes("/") &&
    !SCRIPT_FILE_EXTENSION.test(token)
  );
}

function extractBunRunStepName(segment: string): string | undefined {
  const trimmed = segment.trim();
  if (trimmed === "") {
    return undefined;
  }
  const tokens = trimmed.split(/\s+/u);
  if (tokens[0] !== "bun" || tokens[1] !== "run") {
    return undefined;
  }
  const candidate = tokens
    .slice(2)
    .find((token) => !BUN_RUN_BOOLEAN_FLAGS.has(token));
  return isPackageScriptName(candidate) ? candidate : undefined;
}

function parseBunRunSteps(command: string): readonly string[] {
  const steps: string[] = [];
  for (const rawPart of command.split("&&")) {
    const stepName = extractBunRunStepName(rawPart);
    if (stepName !== undefined) {
      steps.push(stepName);
    }
  }
  return steps;
}

function collectCoveredSteps(
  scripts: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const covered = new Set<string>(HOSTED_CHECK_ENTRY_SCRIPTS);
  const queue = [...HOSTED_CHECK_ENTRY_SCRIPTS];
  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    const body = current === undefined ? undefined : scripts.get(current);
    if (body === undefined) {
      continue;
    }
    for (const nested of parseBunRunSteps(body)) {
      if (!covered.has(nested)) {
        covered.add(nested);
        queue.push(nested);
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
  for (const step of parseBunRunSteps(checkCommand)) {
    if (covered.has(step) || seen.has(step)) {
      continue;
    }
    seen.add(step);
    missing.push(step);
  }
  return Object.freeze(missing);
}
