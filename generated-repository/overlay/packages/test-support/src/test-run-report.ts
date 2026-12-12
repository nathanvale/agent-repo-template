import { lstatSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

export type SkippedTest = {
  readonly title: string;
  readonly reason: string | undefined;
};

export type ReportedFile = {
  readonly file: string;
  readonly tests: number;
  readonly skips: readonly SkippedTest[];
  readonly todos: readonly SkippedTest[];
};

export type TestRunReport =
  | {
      readonly kind: "read";
      readonly tests: number;
      readonly failures: number;
      readonly files: readonly ReportedFile[];
    }
  | { readonly kind: "unreadable" };

export type OutputFailure = {
  readonly kind: "unrelayed";
  readonly cause: string;
};

export type BunSummary =
  | { readonly kind: "read"; readonly files: number }
  | { readonly kind: "unreadable" }
  | OutputFailure;

const rootPattern =
  /^(?:<\?xml\b[^>]*\?>\s*)?<testsuites\b([^>]*)>([\s\S]*)<\/testsuites>$/;
const tagPattern = /<(\/?)(testsuite|testcase|skipped)\b([^>]*?)(\/?)>/g;
const skipReasonPattern = /\[skip: ([^\]]*\S[^\]]*)\]$/;
const entities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decoded(text: string): string {
  return text.replace(
    /&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi,
    (whole, hex?: string, decimal?: string, name?: string) => {
      if (hex !== undefined) return String.fromCodePoint(parseInt(hex, 16));
      if (decimal !== undefined) return String.fromCodePoint(Number(decimal));
      return entities[name?.toLowerCase() ?? ""] ?? whole;
    },
  );
}

function attribute(attributes: string, name: string): string | undefined {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(attributes)?.[1];
  return value === undefined ? undefined : decoded(value);
}

function count(attributes: string, name: string): number {
  return Number(new RegExp(`\\s${name}="(\\d+)"`).exec(attributes)?.[1]);
}

type OpenFile = {
  file: string;
  tests: number;
  skips: SkippedTest[];
  todos: SkippedTest[];
};
type OpenTest = { name: string; skip: "skip" | "todo" | undefined };

function skippedTest(suites: readonly string[], name: string): SkippedTest {
  const path = [...suites, name];
  const reason = path
    .toReversed()
    .map((title) => skipReasonPattern.exec(title)?.[1])
    .find((found) => found !== undefined);
  return { title: path.join(" > "), reason };
}

class ReportReader {
  readonly files: OpenFile[] = [];
  readonly suites: string[] = [];
  open: OpenTest | undefined;

  tag(closing: boolean, name: string, attributes: string, alone: boolean) {
    if (name === "skipped") this.skip(attributes, closing);
    else if (closing) this.close(name);
    else if (name === "testsuite") this.suite(attributes);
    else this.test(attributes, alone);
  }

  skip(attributes: string, closing: boolean) {
    if (this.open === undefined || closing) return;
    const message = attribute(attributes, "message");
    this.open.skip = message === "TODO" ? "todo" : "skip";
  }

  close(name: string) {
    if (name === "testsuite") this.suites.pop();
    else this.closeTest();
  }

  test(attributes: string, alone: boolean) {
    this.open = { name: attribute(attributes, "name") ?? "", skip: undefined };
    if (alone) this.closeTest();
  }

  suite(attributes: string) {
    const name = attribute(attributes, "name") ?? "";
    if (this.suites.length === 0)
      this.files.push({
        file: attribute(attributes, "file") ?? name,
        tests: 0,
        skips: [],
        todos: [],
      });
    this.suites.push(name);
  }

  closeTest() {
    const file = this.files.at(-1);
    const test = this.open;
    this.open = undefined;
    if (file === undefined || test === undefined) return;
    file.tests += 1;
    const skipped = skippedTest(this.suites.slice(1), test.name);
    if (test.skip === "skip") file.skips.push(skipped);
    if (test.skip === "todo") file.todos.push(skipped);
  }
}

// Platform: Bun JUnit reports open with one <testsuites> root holding a <testsuite> per test file; generated repositories carry no XML parser, so this reads only Bun's own element shapes.
export function readTestRunReport(text: string): TestRunReport {
  const root = rootPattern.exec(text.trim());
  const tests = count(root?.[1] ?? "", "tests");
  const failures = count(root?.[1] ?? "", "failures");
  if (!Number.isSafeInteger(tests) || !Number.isSafeInteger(failures))
    return { kind: "unreadable" };
  const reader = new ReportReader();
  for (const [, closing, name, attributes, alone] of (root?.[2] ?? "").matchAll(
    tagPattern,
  ))
    reader.tag(closing === "/", name ?? "", attributes ?? "", alone === "/");
  return { kind: "read", tests, failures, files: reader.files };
}

export function readTestRunReportAt(path: string): TestRunReport {
  try {
    return readTestRunReport(readFileSync(path, "utf8"));
  } catch {
    return { kind: "unreadable" };
  }
}

export function reportEntryKind(path: string): string | undefined {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined) return undefined;
  if (stats.isFile()) return "regular file";
  if (stats.isSymbolicLink()) return "symbolic link";
  if (stats.isDirectory()) return "directory";
  if (stats.isFIFO()) return "FIFO";
  if (stats.isSocket()) return "socket";
  return "device";
}

const summaryPattern = /^Ran \d+ tests? across (\d+) files?\./;
const heldLimit = 65_536;

// Platform: Bun 1.4.5 ends bun test's standard error with "Ran N tests across M files.", counting every test file it ran; the line is Bun's output, not a contract.
function bunSummaryReader() {
  const decoder = new TextDecoder();
  let held = "";
  let files: number | undefined;
  const line = (raw: string) => {
    const found = summaryPattern.exec(raw.replace(/\r$/, ""))?.[1];
    if (found !== undefined) files = Number(found);
  };
  const take = (text: string) => {
    const lines = (held + text).split("\n");
    held = (lines.pop() ?? "").slice(-heldLimit);
    for (const each of lines) line(each);
  };
  return {
    add: (chunk: Uint8Array) => take(decoder.decode(chunk, { stream: true })),
    summary: (): BunSummary => {
      take(decoder.decode());
      line(held);
      held = "";
      return files !== undefined && Number.isSafeInteger(files)
        ? { kind: "read", files }
        : { kind: "unreadable" };
    },
  };
}

export function passBunOutput(
  stream: ReadableStream<Uint8Array>,
  graceMilliseconds: number,
  write = (chunk: Uint8Array) =>
    new Promise<void>((done, fail) =>
      process.stderr.write(chunk, (error) => (error ? fail(error) : done())),
    ),
): () => Promise<BunSummary> {
  const summary = bunSummaryReader();
  const reader = stream.getReader();
  let failure: OutputFailure | undefined;
  const piping = (async () => {
    for (
      let read = await reader.read();
      !read.done;
      read = await reader.read()
    ) {
      summary.add(read.value);
      await write(read.value);
    }
  })().catch((error: unknown) => {
    const cause = error instanceof Error ? error.message : String(error);
    failure = { kind: "unrelayed", cause };
  });
  return async () => {
    let late: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<never>((_, ended) => {
      late = setTimeout(
        () => ended(new Error("grace ended")),
        graceMilliseconds,
      );
    });
    await Promise.race([piping, grace])
      .catch(() => undefined)
      .finally(() => clearTimeout(late));
    await reader.cancel().catch(() => undefined);
    return failure ?? summary.summary();
  };
}

export type ReadTestRunReport = Extract<TestRunReport, { kind: "read" }>;

export type ShortFileCount = {
  readonly kind: "short";
  readonly ran: number;
  readonly listed: number;
  readonly named: readonly string[];
};

export type UnreadSummary = { readonly kind: "unsummarised" } | OutputFailure;

export type FileCount =
  | { readonly kind: "complete" }
  | UnreadSummary
  | ShortFileCount;

export type GivenRun = {
  readonly args: readonly string[];
  readonly cwd: string;
};

const pathArgument = /^(?:\.{1,2})?\//;

export function countFiles(
  report: ReadTestRunReport,
  summary: BunSummary,
  run: GivenRun,
): FileCount {
  if (summary.kind === "unrelayed") return summary;
  if (summary.kind === "unreadable") return { kind: "unsummarised" };
  const listed = new Set(report.files.map(({ file }) => file));
  const missing = summary.files - listed.size;
  if (missing <= 0) return { kind: "complete" };
  const given = run.args
    .filter((arg) => pathArgument.test(arg))
    .map((arg) => resolve(run.cwd, arg))
    .filter((path) => reportEntryKind(path) === "regular file")
    .map((path) => relative(run.cwd, path));
  const named = [...new Set(given)].filter((file) => !listed.has(file));
  return {
    kind: "short",
    ran: summary.files,
    listed: listed.size,
    named: named.length === missing ? named : [],
  };
}

export function skippedTestLines(report: ReadTestRunReport): string[] {
  return report.files.flatMap(({ file, skips, todos }) =>
    [
      ...skips.map((test) => ({ kind: "Skipped", test })),
      ...todos.map((test) => ({ kind: "Todo", test })),
    ].map(
      ({ kind, test }) =>
        `${kind}: ${file}: ${test.title} (reason: ${test.reason ?? "none given"})`,
    ),
  );
}
