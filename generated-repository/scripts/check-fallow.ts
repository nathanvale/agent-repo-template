import { existsSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";

export type PartialSubject = {
  readonly path: string;
  readonly line: number;
  readonly exportedName: string;
  readonly reasonCode: string;
  readonly explanation: string;
};

export type Finished = {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
};

export type SpawnOutcome = {
  readonly stdout: { readonly toString: () => string };
  readonly stderr: { readonly toString: () => string };
  readonly exitCode?: number | null;
  readonly signalCode?: string | number | null;
};

const signalNumbers: ReadonlyMap<string, number> = new Map(
  Object.entries(constants.signals),
);

function signalExitCode(signal: string | number): number {
  if (typeof signal === "number") return 128 + signal;
  const signalNumber = signalNumbers.get(signal);
  return signalNumber !== undefined ? 128 + signalNumber : 2;
}

export function fallowSpawnResult(
  command: string,
  result: SpawnOutcome,
): Finished {
  const stdout = result.stdout.toString();
  const stderr = result.stderr.toString();
  if (
    typeof result.signalCode === "number" ||
    (typeof result.signalCode === "string" && result.signalCode !== "")
  ) {
    const code = signalExitCode(result.signalCode);
    const notice = `${command}: Fallow was terminated by signal ${result.signalCode}. Repair: check memory limits or system logs, then run the check again.\n`;
    return {
      stdout,
      stderr: `${notice}${stderr}`,
      code,
    };
  }
  if (typeof result.exitCode !== "number") {
    const notice = `${command}: Fallow exited without an exit code. Repair: rerun Fallow directly to inspect the crash, then run the check again.\n`;
    return {
      stdout,
      stderr: `${notice}${stderr}`,
      code: 2,
    };
  }
  return {
    stdout,
    stderr,
    code: result.exitCode,
  };
}

export type PartialRefusalKind =
  | "none"
  | "completeness"
  | "capabilities"
  | "type-aware-gate";

type Env = Readonly<Record<string, string | undefined>>;
type RecordMap = Readonly<Record<string, unknown>>;

const incompatibilityMarker = "baseline analysis identity is incompatible in:";
const repairWithSubjects =
  "Repair: use the export or stop exporting it, then run the check again.";
const repairWithoutSubjects =
  "Repair: rerun Fallow dead-code with --format json --type-aware and read semantic.status.";
const doNotRegenerateNotice =
  "Do not regenerate the recorded hits for this refusal: that records the finding instead of fixing it.";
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

function incompatibilityFields(message: string): string[] {
  const start = message.indexOf(incompatibilityMarker);
  if (start === -1) return [];
  const tail = message.slice(start + incompatibilityMarker.length);
  const dot = tail.indexOf(".");
  return (dot === -1 ? tail : tail.slice(0, dot))
    .split(",")
    .map((field) => field.trim());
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

function classifyIncompatibility(
  messages: readonly string[],
): "completeness" | "capabilities" | undefined {
  let sawCapabilities = false;
  for (const message of messages) {
    const fields = incompatibilityFields(message);
    if (fields.includes("completeness")) return "completeness";
    if (fields.includes("capabilities")) sawCapabilities = true;
  }
  return sawCapabilities ? "capabilities" : undefined;
}

function isTypeAwareGateFailure(record: RecordMap): boolean {
  const gates = asRecord(record.gate_outcomes);
  const required = asRecord(gates?.["type-aware-require"]);
  return required?.status === "fail";
}

export function classifyPartialRefusal(result: Finished): PartialRefusalKind {
  if (result.code === 0) return "none";
  const records = parseJsonRecords(result.stdout);
  const messages: string[] = [result.stderr];
  for (const record of records) {
    if (record.error === true && typeof record.message === "string")
      messages.push(record.message);
  }
  const mismatch = classifyIncompatibility(messages);
  if (mismatch !== undefined) return mismatch;
  if (records.some(isTypeAwareGateFailure)) return "type-aware-gate";
  return "none";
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

function hasPartialCompleteness(jsonText: string): boolean {
  for (const report of parseJsonRecords(jsonText)) {
    const meta = asRecord(report._meta);
    const direct = asRecord(asRecord(meta?.type_aware)?.identity)?.completeness;
    const check = asRecord(
      asRecord(asRecord(meta?.check)?.type_aware)?.identity,
    )?.completeness;
    if (direct === "partial" || check === "partial") return true;
  }
  return false;
}

function probePartialSubjects(
  fallow: string,
  tree: string,
  env: Env,
): { readonly subjects: PartialSubject[]; readonly partial: boolean } {
  const probe = Bun.spawnSync(
    [fallow, "dead-code", "--format", "json", "--quiet", "--type-aware"],
    {
      cwd: tree,
      env: { ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const stdout = probe.stdout.toString();
  return {
    subjects: readPartialSubjects(stdout),
    partial: hasPartialCompleteness(stdout),
  };
}

function prependStderr(result: Finished, prefix: string): Finished {
  const stderr =
    result.stderr === "" || prefix.endsWith("\n")
      ? `${prefix}${result.stderr}`
      : `${prefix}\n${result.stderr}`;
  return {
    stdout: result.stdout,
    stderr,
    code: result.code,
  };
}

export function formatPartialRefusal(
  subjects: readonly PartialSubject[],
): string {
  if (subjects.length === 0)
    return `${repairWithoutSubjects}\n${doNotRegenerateNotice}\n`;
  const lines = subjects.map(
    (subject) =>
      `${subject.path}:${subject.line} ${subject.exportedName}: ${subject.reasonCode}. ${subject.explanation}`,
  );
  return `${lines.join("\n")}\n${repairWithSubjects}\n${doNotRegenerateNotice}\n`;
}

export function withPartialRefusal(
  fallow: string,
  tree: string,
  result: Finished,
  env: Env = process.env,
): Finished {
  const kind = classifyPartialRefusal(result);
  switch (kind) {
    case "none":
      return result;
    case "completeness": {
      const probed = probePartialSubjects(fallow, tree, env);
      return prependStderr(result, formatPartialRefusal(probed.subjects));
    }
    case "capabilities": {
      const probed = probePartialSubjects(fallow, tree, env);
      if (probed.subjects.length === 0 && !probed.partial) return result;
      return prependStderr(result, formatPartialRefusal(probed.subjects));
    }
    case "type-aware-gate": {
      const inline = readPartialSubjects(result.stdout);
      const subjects =
        inline.length > 0
          ? inline
          : probePartialSubjects(fallow, tree, env).subjects;
      return prependStderr(result, formatPartialRefusal(subjects));
    }
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

export function runFallowCheck(
  args: readonly string[],
  root: string,
  env: Env = process.env,
): Finished {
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
    fallowSpawnResult("quality:fallow", result),
    env,
  );
}

export function writeFallowResult(result: Finished): void {
  process.stderr.write(result.stderr);
  process.stdout.write(result.stdout);
  process.exitCode = result.code;
}

if (import.meta.main) {
  writeFallowResult(runFallowCheck(process.argv.slice(2), process.cwd()));
}
