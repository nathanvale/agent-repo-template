import { existsSync } from "node:fs";
import { join } from "node:path";

export type PartialSubject = {
  readonly path: string;
  readonly line: number;
  readonly exportedName: string;
  readonly reasonCode: string;
  readonly explanation: string;
};

export type FallowResult = {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
};

type Env = Readonly<Record<string, string | undefined>>;
type RecordMap = Readonly<Record<string, unknown>>;

const incompatibilityMarker = "baseline analysis identity is incompatible in:";
const repairWithSubjects =
  "Repair: use the export or stop exporting it, then run the check again.";
const repairWithoutSubjects =
  "Repair: rerun Fallow dead-code with --format json --type-aware and read semantic.status.";
const defaultFallowArgs: readonly string[] = [
  "--format",
  "json",
  "--quiet",
  "--type-aware",
  "--type-aware-require",
  "complete",
  "--fail-on-issues",
  "--baseline-mode",
  "identity",
  "--baseline",
  "recorded-hits/fallow-dead-code.json",
  "--dupes-baseline",
  "recorded-hits/fallow-duplicates.json",
  "--health-baseline",
  "recorded-hits/fallow-health.json",
];

function asRecord(value: unknown): RecordMap | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.fromEntries(Object.entries(value));
}

function messageNamesCompleteness(message: string): boolean {
  const start = message.indexOf(incompatibilityMarker);
  if (start === -1) return false;
  const tail = message.slice(start + incompatibilityMarker.length);
  const dot = tail.indexOf(".");
  const fields = (dot === -1 ? tail : tail.slice(0, dot)).split(",");
  return fields.some((field) => field.trim() === "completeness");
}

function parseJsonRecords(text: string): RecordMap[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  try {
    const whole = asRecord(JSON.parse(trimmed));
    if (whole) return [whole];
  } catch {
    const records: RecordMap[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      const entry = line.trim();
      if (!entry.startsWith("{") || !entry.endsWith("}")) continue;
      try {
        const parsed = asRecord(JSON.parse(entry));
        if (parsed) records.push(parsed);
      } catch {
        continue;
      }
    }
    return records;
  }
  return [];
}

export function isPartialMismatch(result: FallowResult): boolean {
  if (result.code === 0) return false;
  if (messageNamesCompleteness(result.stderr)) return true;
  for (const record of parseJsonRecords(result.stdout)) {
    if (
      record.error === true &&
      typeof record.message === "string" &&
      messageNamesCompleteness(record.message)
    )
      return true;
  }
  return false;
}

function readPartialSubject(value: unknown): PartialSubject | undefined {
  const semantic = asRecord(value);
  if (semantic?.status !== "partial") return undefined;
  const subject = asRecord(semantic.subject);
  if (!subject) return undefined;
  const path = subject.path;
  const line = subject.line;
  const exportedName =
    typeof subject.exported_name === "string" && subject.exported_name !== ""
      ? subject.exported_name
      : subject.local_name;
  const reasonCode = semantic.reason_code;
  const explanation = semantic.explanation;
  if (
    typeof path !== "string" ||
    path === "" ||
    typeof line !== "number" ||
    !Number.isInteger(line) ||
    line <= 0 ||
    typeof exportedName !== "string" ||
    exportedName === "" ||
    typeof reasonCode !== "string" ||
    reasonCode === "" ||
    typeof explanation !== "string" ||
    explanation === ""
  )
    return undefined;
  return { path, line, exportedName, reasonCode, explanation };
}

function collectFromFindings(
  scope: RecordMap | undefined,
  push: (subject: PartialSubject) => void,
): void {
  if (!scope) return;
  for (const value of Object.values(scope)) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      const finding = asRecord(item);
      if (!finding) continue;
      const partial = readPartialSubject(finding.semantic);
      if (partial) push(partial);
    }
  }
}

function collectDecisions(
  typeAware: RecordMap | undefined,
  push: (subject: PartialSubject) => void,
): void {
  if (!typeAware || !Array.isArray(typeAware.candidate_decisions)) return;
  for (const decision of typeAware.candidate_decisions) {
    const partial = readPartialSubject(decision);
    if (partial) push(partial);
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareSubjects(left: PartialSubject, right: PartialSubject): number {
  return (
    compareText(left.path, right.path) ||
    left.line - right.line ||
    compareText(left.exportedName, right.exportedName) ||
    compareText(left.reasonCode, right.reasonCode)
  );
}

export function readPartialSubjects(jsonText: string): PartialSubject[] {
  const subjects: PartialSubject[] = [];
  const seen = new Set<string>();
  const push = (subject: PartialSubject): void => {
    const key = `${subject.path}:${subject.line}:${subject.exportedName}:${subject.reasonCode}`;
    if (seen.has(key)) return;
    seen.add(key);
    subjects.push(subject);
  };
  for (const report of parseJsonRecords(jsonText)) {
    collectFromFindings(report, push);
    collectFromFindings(asRecord(report.dead_code), push);
    const meta = asRecord(report._meta);
    collectDecisions(asRecord(meta?.type_aware), push);
    collectDecisions(asRecord(asRecord(meta?.check)?.type_aware), push);
  }
  return subjects.toSorted(compareSubjects);
}

export function formatPartialRefusal(
  subjects: readonly PartialSubject[],
): string {
  if (subjects.length === 0) return `${repairWithoutSubjects}\n`;
  const lines = subjects.map(
    (subject) =>
      `${subject.path}:${subject.line} ${subject.exportedName}: ${subject.reasonCode}. ${subject.explanation}`,
  );
  return `${lines.join("\n")}\n${repairWithSubjects}\n`;
}

export function withPartialRefusal(
  fallow: string,
  tree: string,
  result: FallowResult,
  env: Env = process.env,
): FallowResult {
  if (!isPartialMismatch(result)) return result;
  const probe = Bun.spawnSync(
    [fallow, "dead-code", "--format", "json", "--quiet", "--type-aware"],
    {
      cwd: tree,
      env: { ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const explanation = formatPartialRefusal(
    readPartialSubjects(probe.stdout.toString()),
  );
  const prefix =
    result.stderr === "" || result.stderr.endsWith("\n")
      ? result.stderr
      : `${result.stderr}\n`;
  return {
    stdout: result.stdout,
    stderr: `${prefix}${explanation}`,
    code: result.code,
  };
}

export function runFallowCheck(
  args: readonly string[],
  root: string,
  env: Env = process.env,
): FallowResult {
  const fallow = join(root, "node_modules/.bin/fallow");
  if (!existsSync(fallow))
    return {
      stdout: "",
      stderr: `quality:fallow: ${fallow} is missing. Repair: run bun install --frozen-lockfile, then run the check again.\n`,
      code: 2,
    };
  const forwarded = args[0] === "--" ? args.slice(1) : args;
  const result = Bun.spawnSync([fallow, ...defaultFallowArgs, ...forwarded], {
    cwd: root,
    env: { ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return withPartialRefusal(
    fallow,
    root,
    {
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
      code: result.exitCode,
    },
    env,
  );
}

export function writeFallowResult(result: FallowResult): void {
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}

if (import.meta.main) {
  writeFallowResult(runFallowCheck(process.argv.slice(2), process.cwd()));
}
