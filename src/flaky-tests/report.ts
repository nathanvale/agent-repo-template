import { existsSync, lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { resolvedPathOf } from "../state-home.ts";

export const flakyTestsFile = "recorded-hits/flaky-tests.json";

export type FlakyTest = {
  readonly package: string;
  readonly file: string;
  readonly name: string;
  readonly reason: string;
};

export type TestOutcome = "passed" | "failed" | "skipped";

export type TestCaseRun = {
  readonly file: string;
  readonly name: string;
  readonly outcome: TestOutcome;
};

type OpenTestCase = {
  readonly file: string;
  readonly name: string;
  outcome: TestOutcome;
};

const tagPattern =
  /<(\/?)(testsuites|testsuite|testcase|failure|error|skipped)\b((?:[^>"]|"[^"]*")*?)(\/?)>/g;
const attributePattern = /([\w:-]+)="([^"]*)"/g;
const entityPattern = /&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g;
const namedEntities = new Map([
  ["lt", "<"],
  ["gt", ">"],
  ["amp", "&"],
  ["quot", '"'],
  ["apos", "'"],
]);
const testNameSeparator = " > ";
const malformedRepair = `restore ${flakyTestsFile} from git, or rewrite it with bun src/cli.ts tests flaky record --all.`;

function unescapeXml(text: string): string {
  return text.replace(entityPattern, (whole, entity: string) => {
    const named = namedEntities.get(entity);
    if (named !== undefined) return named;
    const code = entity.startsWith("#x")
      ? Number.parseInt(entity.slice(2), 16)
      : Number.parseInt(entity.slice(1), 10);
    return Number.isSafeInteger(code) ? String.fromCodePoint(code) : whole;
  });
}

function attributesOf(raw: string): ReadonlyMap<string, string> {
  return new Map(
    [...raw.matchAll(attributePattern)].map(([, name = "", value = ""]) => [
      name,
      unescapeXml(value),
    ]),
  );
}

type ReportReader = {
  sawRoot: boolean;
  rootsOpen: number;
  readonly suites: string[];
  readonly runs: TestCaseRun[];
  open: OpenTestCase | undefined;
};

type Tag = {
  readonly closing: boolean;
  readonly selfClosing: boolean;
  readonly attributes: ReadonlyMap<string, string>;
};

function readRoot(reader: ReportReader, tag: Tag): void {
  if (tag.closing) {
    if (reader.rootsOpen === 0)
      throw new Error(
        "JUnit report closes </testsuites> without an opening tag.",
      );
    reader.rootsOpen -= 1;
    return;
  }
  reader.sawRoot = true;
  if (!tag.selfClosing) reader.rootsOpen += 1;
}

function readSuite(reader: ReportReader, tag: Tag): void {
  if (tag.closing) {
    if (reader.suites.length === 0)
      throw new Error(
        "JUnit report closes </testsuite> without an opening tag.",
      );
    reader.suites.pop();
    return;
  }
  if (!tag.selfClosing) reader.suites.push(tag.attributes.get("name") ?? "");
}

function readTestCase(reader: ReportReader, tag: Tag): void {
  if (tag.closing) {
    if (reader.open === undefined)
      throw new Error(
        "JUnit report closes </testcase> without an opening tag.",
      );
    reader.runs.push({ ...reader.open });
    reader.open = undefined;
    return;
  }
  if (reader.open !== undefined)
    throw new Error(
      "JUnit report opens <testcase> before closing the previous one.",
    );
  const run: OpenTestCase = {
    file: tag.attributes.get("file") ?? "",
    name: [...reader.suites.slice(1), tag.attributes.get("name") ?? ""].join(
      testNameSeparator,
    ),
    outcome: "passed",
  };
  if (tag.selfClosing) reader.runs.push(run);
  else reader.open = run;
}

function applyTag(
  reader: ReportReader,
  closing: string | undefined,
  name: string | undefined,
  raw: string,
  selfClosing: string | undefined,
): void {
  const tag = {
    closing: closing === "/",
    selfClosing: selfClosing === "/",
    attributes: attributesOf(raw),
  };
  if (name === "testsuites") readRoot(reader, tag);
  else if (name === "testsuite") readSuite(reader, tag);
  else if (name === "testcase") readTestCase(reader, tag);
  else if (reader.open !== undefined && !tag.closing)
    reader.open.outcome = name === "skipped" ? "skipped" : "failed";
}

function assertReportComplete(reader: ReportReader): void {
  if (!reader.sawRoot)
    throw new Error("JUnit report has no <testsuites> root element.");
  if (reader.rootsOpen !== 0)
    throw new Error(
      "JUnit report is truncated: unclosed <testsuites> element.",
    );
  if (reader.suites.length !== 0)
    throw new Error("JUnit report is truncated: unclosed <testsuite> element.");
  if (reader.open !== undefined)
    throw new Error("JUnit report is truncated: unclosed <testcase> element.");
}

export function junitTestRuns(xml: string): TestCaseRun[] {
  const trimmed = xml.trim();
  if (trimmed === "") throw new Error("JUnit report is empty.");
  if (
    !trimmed.endsWith(">") ||
    trimmed.lastIndexOf("<") > trimmed.lastIndexOf(">")
  )
    throw new Error("JUnit report is truncated mid-tag.");
  const reader: ReportReader = {
    sawRoot: false,
    rootsOpen: 0,
    suites: [],
    runs: [],
    open: undefined,
  };
  for (const [, closing, name, raw = "", selfClosing] of trimmed.matchAll(
    tagPattern,
  ))
    applyTag(reader, closing, name, raw, selfClosing);
  assertReportComplete(reader);
  return reader.runs;
}

export function misplacedFlakyTestsFile(
  root: string,
  path: string,
): string | null {
  if (existsSync(path) && !lstatSync(path).isFile())
    return "is a symlink or not a regular file";
  const inside = relative(resolvedPathOf(root), resolvedPathOf(path));
  return inside.startsWith("..") || isAbsolute(inside)
    ? `resolves outside the checkout (${resolvedPathOf(path)})`
    : null;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Reflect.get(value, key)
    : undefined;
}

function flakyTestOf(value: unknown, path: string): FlakyTest {
  const [name, file, owner, reason] = ["name", "file", "package", "reason"].map(
    (key) => field(value, key),
  );
  if (
    typeof name !== "string" ||
    typeof file !== "string" ||
    typeof owner !== "string" ||
    typeof reason !== "string"
  )
    throw new Error(
      `${path} holds an entry without string package, file, name and reason: ${JSON.stringify(value)}. Repair: ${malformedRepair}`,
    );
  return { package: owner, file, name, reason };
}

export function readFlakyTests(root: string): FlakyTest[] {
  const path = join(root, flakyTestsFile);
  if (!existsSync(path)) return [];
  const misplaced = misplacedFlakyTestsFile(root, path);
  if (misplaced !== null)
    throw new Error(
      `${flakyTestsFile} ${misplaced}. Repair: replace ${flakyTestsFile} with a regular file inside this checkout, then run the command again.`,
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(
      `${path} is not JSON: ${error instanceof Error ? error.message : String(error)}. Repair: ${malformedRepair}`,
      { cause: error },
    );
  }
  const tests = field(parsed, "tests");
  if (!Array.isArray(tests))
    throw new Error(`${path} has no "tests" list. Repair: ${malformedRepair}`);
  return tests.map((entry: unknown) => flakyTestOf(entry, path));
}
