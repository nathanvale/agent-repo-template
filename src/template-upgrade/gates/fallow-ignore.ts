const IGNORE_PATTERN_EVIDENCE =
  /^(ignorePatterns|entry|boundaries\.coverage\.allowUnmatched):\s*\+\s*(.+)$/u;
const RULE_SEVERITY_PREFIX = "rule-severity: ";
const PROTECTED_DIFF_RULES = new Set(["weakened-tests", "added-suppression"]);
const RULE_SEVERITY_RANK: Readonly<Record<string, number>> = {
  off: 0,
  warn: 1,
  error: 2,
};

export function asObject(
  value: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(value));
}

export function readArrayField(
  record: Readonly<Record<string, unknown>>,
  key: string,
): readonly unknown[] {
  const value = record[key];
  return Array.isArray(value) ? value : [];
}

export function readTextField(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function parseJsonLine(
  rawLine: string,
): Readonly<Record<string, unknown>> | undefined {
  const trimmed = rawLine.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return undefined;
  try {
    return asObject(JSON.parse(trimmed));
  } catch {
    return undefined;
  }
}

function readStringArray(
  record: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string[] {
  if (record === undefined) return [];
  return readArrayField(record, key).filter(
    (entry): entry is string => typeof entry === "string" && entry !== "",
  );
}

export function readFallowIgnorePatterns(
  text: string | undefined,
): readonly string[] {
  if (text === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const obj = asObject(parsed);
  if (obj === undefined) return [];
  const boundaries = asObject(obj.boundaries);
  const coverage =
    boundaries === undefined ? undefined : asObject(boundaries.coverage);
  return [
    ...readStringArray(obj, "ignorePatterns"),
    ...readStringArray(obj, "entry").map((entry) => `entry: ${entry}`),
    ...readStringArray(coverage, "allowUnmatched").map(
      (entry) => `boundaries.coverage.allowUnmatched: ${entry}`,
    ),
  ];
}

function readRuleSeverities(
  text: string | undefined,
): ReadonlyMap<string, string> {
  if (text === undefined) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return new Map();
  }
  const obj = asObject(parsed);
  const rules = obj === undefined ? undefined : asObject(obj.rules);
  if (rules === undefined) return new Map();
  const result = new Map<string, string>();
  for (const [rule, value] of Object.entries(rules)) {
    if (typeof value === "string" && Object.hasOwn(RULE_SEVERITY_RANK, value)) {
      result.set(rule, value);
    }
  }
  return result;
}

export function addedFallowIgnorePatterns(
  oldText: string | undefined,
  newText: string | undefined,
): readonly string[] {
  const existing = new Set(readFallowIgnorePatterns(oldText));
  const added: string[] = [];
  const seen = new Set<string>();
  for (const pattern of readFallowIgnorePatterns(newText)) {
    if (!existing.has(pattern) && !seen.has(pattern)) {
      seen.add(pattern);
      added.push(pattern);
    }
  }
  const oldRules = readRuleSeverities(oldText);
  const newRules = readRuleSeverities(newText);
  for (const [rule, oldSeverity] of oldRules) {
    if (PROTECTED_DIFF_RULES.has(rule)) continue;
    const newSeverity = newRules.get(rule);
    if (newSeverity === undefined) continue;
    const oldRank = RULE_SEVERITY_RANK[oldSeverity];
    const newRank = RULE_SEVERITY_RANK[newSeverity];
    if (oldRank !== undefined && newRank !== undefined && newRank < oldRank) {
      const entry = `${RULE_SEVERITY_PREFIX}${rule}: ${oldSeverity} -> ${newSeverity}`;
      if (!seen.has(entry)) {
        seen.add(entry);
        added.push(entry);
      }
    }
  }
  return Object.freeze(added);
}

export function formatAddedFallowIgnorePatternLine(pattern: string): string {
  if (pattern.startsWith(RULE_SEVERITY_PREFIX)) {
    return `relaxes \`${pattern.slice(RULE_SEVERITY_PREFIX.length)}\` in Fallow's rules`;
  }
  return `adds \`${pattern}\` to Fallow's skip list`;
}

function isZeroField(
  record: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
): boolean {
  if (record === undefined) return false;
  return keys.every((key) => record[key] === 0);
}

function findAuditJson(
  output: string,
): Readonly<Record<string, unknown>> | undefined {
  let audit: Readonly<Record<string, unknown>> | undefined;
  for (const rawLine of output.split(/\r?\n/)) {
    const obj = parseJsonLine(rawLine);
    if (obj !== undefined && obj.kind === "audit") audit = obj;
  }
  return audit;
}

function ignorePatternKey(evidence: string | undefined): string | undefined {
  if (evidence === undefined) return undefined;
  const match = IGNORE_PATTERN_EVIDENCE.exec(evidence);
  const field = match?.[1];
  const pattern = match?.[2]?.trim();
  if (field === undefined || pattern === undefined) return undefined;
  return field === "ignorePatterns" ? pattern : `${field}: ${pattern}`;
}

function isAllowedRuleSeverityEvidence(
  evidence: string | undefined,
  allowedPatterns: ReadonlySet<string>,
): boolean {
  if (evidence === undefined) return false;
  const trimmed = evidence.trim();
  const ruleName = trimmed.split(":")[0]?.trim() ?? "";
  return (
    !PROTECTED_DIFF_RULES.has(ruleName) &&
    allowedPatterns.has(`${RULE_SEVERITY_PREFIX}${trimmed}`)
  );
}

function isAllowedIgnorePatternFinding(
  entry: unknown,
  allowedPatterns: ReadonlySet<string>,
): boolean {
  const finding = asObject(entry);
  if (
    finding === undefined ||
    readTextField(finding, "rule") !== "weakened-tests" ||
    readTextField(finding, "path") !== ".fallowrc.json"
  ) {
    return false;
  }
  const kind = readTextField(finding, "kind");
  const evidence = readTextField(finding, "evidence");
  if (kind === "ignore-pattern") {
    const key = ignorePatternKey(evidence);
    return key !== undefined && allowedPatterns.has(key);
  }
  if (kind === "rule-severity") {
    return isAllowedRuleSeverityEvidence(evidence, allowedPatterns);
  }
  return false;
}

const ZERO_SUMMARY_KEYS = [
  "dead_code_issues",
  "complexity_findings",
  "duplication_clone_groups",
];
const FAILING_SUMMARY_FLAGS = [
  "dead_code_has_errors",
  "dead_code_skipped",
  "complexity_skipped",
  "duplication_skipped",
];

function isEmptyList(value: unknown): boolean {
  return value == null || (Array.isArray(value) && value.length === 0);
}

function hasCleanAuditSummary(
  audit: Readonly<Record<string, unknown>>,
): boolean {
  const summary = asObject(audit.summary);
  if (!isZeroField(summary, ZERO_SUMMARY_KEYS)) return false;
  return FAILING_SUMMARY_FLAGS.every((key) => summary?.[key] !== true);
}

function hasEmptyAuditSections(
  audit: Readonly<Record<string, unknown>>,
): boolean {
  const deadCode = asObject(audit.dead_code);
  if (deadCode !== undefined && deadCode.total_issues !== 0) return false;
  const complexity = asObject(audit.complexity);
  if (
    complexity !== undefined &&
    (!isEmptyList(complexity.findings) ||
      !isEmptyList(complexity.styling_findings))
  ) {
    return false;
  }
  const duplication = asObject(audit.duplication);
  return duplication === undefined || isEmptyList(duplication.clone_groups);
}

function hasZeroOtherAuditIssues(
  audit: Readonly<Record<string, unknown>>,
): boolean {
  return hasCleanAuditSummary(audit) && hasEmptyAuditSections(audit);
}

export function onlyTemplateAddedIgnorePatternFindings(
  auditJsonOutput: string,
  allowedPatterns: ReadonlySet<string>,
): boolean {
  if (allowedPatterns.size === 0) return false;
  const audit = findAuditJson(auditJsonOutput);
  if (audit === undefined || readTextField(audit, "verdict") !== "fail") {
    return false;
  }
  if (!hasZeroOtherAuditIssues(audit)) {
    return false;
  }
  const diffRisk = asObject(audit.diff_risk);
  const findings =
    diffRisk === undefined ? [] : readArrayField(diffRisk, "findings");
  return (
    findings.length > 0 &&
    findings.every((entry) =>
      isAllowedIgnorePatternFinding(entry, allowedPatterns),
    )
  );
}

function combinedGatesPassed(
  parsed: Readonly<Record<string, unknown>>,
): boolean {
  const outcomes = asObject(parsed.gate_outcomes);
  if (outcomes === undefined) return false;
  return ![
    "error-severity-findings",
    "duplication-findings",
    "health-findings",
  ].some((gate) => asObject(outcomes[gate])?.status === "fail");
}

function hasWouldPruneFile(parsed: Readonly<Record<string, unknown>>): boolean {
  return readArrayField(parsed, "files").some(
    (entry) => asObject(entry)?.status === "would-prune",
  );
}

export function isStaleRecordedHitWeedFailure(output: string): boolean {
  let sawCombinedPass = false;
  let sawWouldPrune = false;
  for (const rawLine of output.split(/\r?\n/)) {
    const parsed = parseJsonLine(rawLine);
    if (parsed === undefined) continue;
    if (parsed.kind === "combined" && combinedGatesPassed(parsed)) {
      sawCombinedPass = true;
    } else if (parsed.kind === "baselines-prune" && hasWouldPruneFile(parsed)) {
      sawWouldPrune = true;
    }
  }
  return sawCombinedPass && sawWouldPrune;
}
