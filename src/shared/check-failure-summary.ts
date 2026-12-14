const DEFAULT_MAX_TAIL_BYTES = 4_096;
const UTF8_ENCODER = new TextEncoder();

interface CheckFailureSummaryOptions {
  readonly output: string;
  readonly maxTailBytes?: number;
}

type CheckFailureSummary =
  | {
      readonly kind: "failing-tests";
      readonly failingLines: readonly [string, ...string[]];
      readonly tail: string;
      readonly truncated: boolean;
    }
  | {
      readonly kind: "raw-tail";
      readonly tail: string;
      readonly truncated: boolean;
    };

const FAILING_TEST_PATTERNS: readonly RegExp[] = [
  /^\s*(?:\S+:\s+)?\(fail\)\s+.+$/,
  /^\s*(?:\S+:\s+)?✗\s+.+$/,
  /^\s*(?:\S+:\s+)?FAIL\s+.+$/,
];

const TEST_SUMMARY_PATTERNS: readonly RegExp[] = [
  /^\s*(?:\S+:\s+)?[1-9]\d*\s+fail\b.*$/,
  /^\s*(?:\S+:\s+)?Ran\s+\d+\s+tests?\b.*$/,
];

function isFailingTestLine(line: string): boolean {
  return FAILING_TEST_PATTERNS.some((pattern) => pattern.test(line));
}

function isTestSummaryLine(line: string): boolean {
  return TEST_SUMMARY_PATTERNS.some((pattern) => pattern.test(line));
}

function alignTailToLine(rawSlice: string, startIndex: number): string {
  if (startIndex === 0) return rawSlice;
  const firstNewline = rawSlice.indexOf("\n");
  if (firstNewline < 0 || firstNewline >= rawSlice.length - 1) return rawSlice;
  const aligned = rawSlice.slice(firstNewline + 1);
  return aligned.trim() === "" ? rawSlice : aligned;
}

function sliceTailUtf8(
  text: string,
  maxBytes: number,
): { readonly tail: string; readonly truncated: boolean } {
  if (maxBytes <= 0) {
    return { tail: "", truncated: text.length > 0 };
  }
  if (UTF8_ENCODER.encode(text).byteLength <= maxBytes) {
    return { tail: text, truncated: false };
  }
  const codePoints = [...text];
  let keptBytes = 0;
  let startIndex = codePoints.length;
  for (let index = codePoints.length - 1; index >= 0; index -= 1) {
    const pointBytes = UTF8_ENCODER.encode(codePoints[index] ?? "").byteLength;
    if (keptBytes + pointBytes > maxBytes) break;
    keptBytes += pointBytes;
    startIndex = index;
  }
  const rawSlice = codePoints.slice(startIndex).join("");
  return { tail: alignTailToLine(rawSlice, startIndex), truncated: true };
}

function collectFailingLines(output: string): string[] {
  const failing: string[] = [];
  const summary: string[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === "") continue;
    if (isFailingTestLine(trimmed)) {
      failing.push(trimmed);
    } else if (isTestSummaryLine(trimmed)) {
      summary.push(trimmed);
    }
  }
  if (failing.length === 0) return [];
  return [...failing, ...summary];
}

function readCheckFailureSummary(
  options: CheckFailureSummaryOptions,
): CheckFailureSummary {
  const maxTailBytes = options.maxTailBytes ?? DEFAULT_MAX_TAIL_BYTES;
  const trimmed = options.output.trimEnd();
  const { tail, truncated } = sliceTailUtf8(trimmed, maxTailBytes);
  const failingLines = collectFailingLines(trimmed);
  const [first, ...rest] = failingLines;
  if (first !== undefined) {
    return {
      kind: "failing-tests",
      failingLines: Object.freeze([first, ...rest] as const),
      tail,
      truncated,
    };
  }
  return { kind: "raw-tail", tail, truncated };
}

export function formatCheckFailureSummary(options: {
  readonly output: string;
  readonly maxTailBytes?: number;
}): string {
  const summary = readCheckFailureSummary(options);
  const tailBlock = summary.truncated
    ? `... (truncated)\n${summary.tail}`
    : summary.tail;
  switch (summary.kind) {
    case "failing-tests": {
      const header = [
        "Failing tests:",
        ...summary.failingLines.map((line) => `  ${line}`),
      ].join("\n");
      return tailBlock === "" ? header : `${header}\n\n${tailBlock}`;
    }
    case "raw-tail":
      return tailBlock;
    default: {
      const exhaustive: never = summary;
      return exhaustive;
    }
  }
}
