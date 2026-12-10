import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { resolvedPathOf } from "../shared/state-home.ts";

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

const xmlHeaderPattern = /^<\?xml\b[^?]*\?>\s*/;
const tagPattern = /<(\/?)([A-Za-z_][\w:-]*)((?:[^<>"]|"[^"<]*")*?)(\/?)>/g;
const outcomeTags = new Set(["failure", "error", "skipped"]);
const outputTags = new Set(["system-out", "system-err"]);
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
const malformedRepair = `restore ${flakyTestsFile} from git, or remove it so the next bun src/cli.ts tests flaky record --all writes it again.`;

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
  rootOpen: boolean;
  readonly suites: string[];
  readonly runs: TestCaseRun[];
  open: OpenTestCase | undefined;
  propertiesOpen: boolean;
  detail: string | undefined;
};

type Tag = {
  readonly closing: boolean;
  readonly selfClosing: boolean;
  readonly attributes: ReadonlyMap<string, string>;
};

function checkBetween(reader: ReportReader, between: string): void {
  if (reader.detail !== undefined) {
    if (between.includes("<"))
      throw new Error("JUnit report contains unescaped < in text.");
    return;
  }
  if (between.trim() !== "")
    throw new Error("JUnit report contains unexpected content outside tags.");
}

function assertNoOpenDetail(reader: ReportReader): void {
  if (reader.detail !== undefined)
    throw new Error(
      `JUnit report is truncated: unclosed <${reader.detail}> element.`,
    );
  if (reader.propertiesOpen)
    throw new Error(
      "JUnit report is truncated: unclosed <properties> element.",
    );
}

function assertNoOpenTestCase(reader: ReportReader): void {
  assertNoOpenDetail(reader);
  if (reader.open !== undefined)
    throw new Error("JUnit report is truncated: unclosed <testcase> element.");
}

function readRoot(reader: ReportReader, tag: Tag): void {
  if (tag.closing) {
    if (!reader.rootOpen)
      throw new Error(
        "JUnit report closes </testsuites> without an opening tag.",
      );
    assertNoOpenTestCase(reader);
    if (reader.suites.length !== 0)
      throw new Error(
        "JUnit report is truncated: unclosed <testsuite> element.",
      );
    reader.rootOpen = false;
    return;
  }
  if (reader.sawRoot)
    throw new Error(
      "JUnit report has more than one <testsuites> root element.",
    );
  reader.sawRoot = true;
  reader.rootOpen = !tag.selfClosing;
}

function readSuite(reader: ReportReader, tag: Tag): void {
  if (!reader.rootOpen)
    throw new Error("JUnit report places <testsuite> outside <testsuites>.");
  assertNoOpenTestCase(reader);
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

function openTestCase(reader: ReportReader, tag: Tag): void {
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

function readTestCase(reader: ReportReader, tag: Tag): void {
  if (!reader.rootOpen || reader.suites.length === 0)
    throw new Error("JUnit report places <testcase> outside <testsuite>.");
  assertNoOpenDetail(reader);
  if (!tag.closing) {
    openTestCase(reader, tag);
    return;
  }
  if (reader.open === undefined)
    throw new Error("JUnit report closes </testcase> without an opening tag.");
  reader.runs.push({ ...reader.open });
  reader.open = undefined;
}

function readProperties(reader: ReportReader, tag: Tag): void {
  if (tag.closing) {
    if (reader.detail !== undefined)
      throw new Error(
        `JUnit report is truncated: unclosed <${reader.detail}> element.`,
      );
    if (!reader.propertiesOpen)
      throw new Error(
        "JUnit report closes </properties> without an opening tag.",
      );
    reader.propertiesOpen = false;
    return;
  }
  if (!reader.rootOpen)
    throw new Error("JUnit report places <properties> outside <testsuites>.");
  if (reader.detail !== undefined)
    throw new Error(
      `JUnit report nests <properties> inside <${reader.detail}>.`,
    );
  if (reader.propertiesOpen)
    throw new Error("JUnit report nests <properties> inside <properties>.");
  if (!tag.selfClosing) reader.propertiesOpen = true;
}

function readProperty(reader: ReportReader, tag: Tag): void {
  if (tag.closing) {
    if (reader.detail !== "property")
      throw new Error(
        "JUnit report closes </property> without a matching opening tag.",
      );
    reader.detail = undefined;
    return;
  }
  if (!reader.propertiesOpen)
    throw new Error("JUnit report places <property> outside <properties>.");
  if (reader.detail !== undefined)
    throw new Error(`JUnit report nests <property> inside <${reader.detail}>.`);
  if (!tag.selfClosing) reader.detail = "property";
}

function openDetail(reader: ReportReader, name: string, tag: Tag): void {
  if (reader.detail !== undefined)
    throw new Error(`JUnit report nests <${name}> inside <${reader.detail}>.`);
  if (reader.propertiesOpen)
    throw new Error(
      "JUnit report is truncated: unclosed <properties> element.",
    );
  if (outcomeTags.has(name)) {
    if (reader.open === undefined)
      throw new Error(`JUnit report places <${name}> outside <testcase>.`);
    reader.open.outcome = name === "skipped" ? "skipped" : "failed";
  } else if (!reader.rootOpen || reader.suites.length === 0) {
    throw new Error(`JUnit report places <${name}> outside <testsuite>.`);
  }
  if (!tag.selfClosing) reader.detail = name;
}

function readDetail(reader: ReportReader, name: string, tag: Tag): void {
  if (!tag.closing) {
    openDetail(reader, name, tag);
    return;
  }
  if (reader.detail !== name)
    throw new Error(
      `JUnit report closes </${name}> without a matching opening tag.`,
    );
  reader.detail = undefined;
}

const tagReaders = new Map<string, (reader: ReportReader, tag: Tag) => void>([
  ["testsuites", readRoot],
  ["testsuite", readSuite],
  ["testcase", readTestCase],
  ["properties", readProperties],
  ["property", readProperty],
]);

function applyTag(
  reader: ReportReader,
  closing: string | undefined,
  name: string,
  raw: string,
  selfClosing: string | undefined,
): void {
  const tag = {
    closing: closing === "/",
    selfClosing: selfClosing === "/",
    attributes: attributesOf(raw),
  };
  if (tag.closing && (tag.selfClosing || raw.trim() !== ""))
    throw new Error(`JUnit report has malformed closing </${name}> tag.`);
  const read = tagReaders.get(name);
  if (read !== undefined) read(reader, tag);
  else if (outcomeTags.has(name) || outputTags.has(name))
    readDetail(reader, name, tag);
  else throw new Error(`JUnit report contains unexpected <${name}> tag.`);
}

function assertReportComplete(reader: ReportReader): void {
  if (!reader.sawRoot)
    throw new Error("JUnit report has no <testsuites> root element.");
  if (reader.rootOpen)
    throw new Error(
      "JUnit report is truncated: unclosed <testsuites> element.",
    );
  if (reader.suites.length !== 0)
    throw new Error("JUnit report is truncated: unclosed <testsuite> element.");
  if (reader.open !== undefined)
    throw new Error("JUnit report is truncated: unclosed <testcase> element.");
  if (reader.propertiesOpen)
    throw new Error(
      "JUnit report is truncated: unclosed <properties> element.",
    );
  if (reader.detail !== undefined)
    throw new Error(
      `JUnit report is truncated: unclosed <${reader.detail}> element.`,
    );
}

export function junitTestRuns(xml: string): TestCaseRun[] {
  const trimmed = xml.trim();
  if (trimmed === "") throw new Error("JUnit report is empty.");
  if (
    !trimmed.endsWith(">") ||
    trimmed.lastIndexOf("<") > trimmed.lastIndexOf(">")
  )
    throw new Error("JUnit report is truncated mid-tag.");
  const body = trimmed.replace(xmlHeaderPattern, "");
  const reader: ReportReader = {
    sawRoot: false,
    rootOpen: false,
    suites: [],
    runs: [],
    open: undefined,
    propertiesOpen: false,
    detail: undefined,
  };
  let cursor = 0;
  for (const match of body.matchAll(tagPattern)) {
    const [, closing, name = "", raw = "", selfClosing] = match;
    checkBetween(reader, body.slice(cursor, match.index));
    cursor = match.index + match[0].length;
    applyTag(reader, closing, name, raw, selfClosing);
  }
  if (body.slice(cursor).trim() !== "")
    throw new Error("JUnit report contains trailing or unrecognized content.");
  assertReportComplete(reader);
  return reader.runs;
}

export function misplacedFlakyTestsFile(
  root: string,
  path: string,
): string | null {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry !== undefined && !entry.isFile())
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

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function flakyTestOf(value: unknown, path: string): FlakyTest {
  const [name, file, owner, reason] = ["name", "file", "package", "reason"].map(
    (key) => field(value, key),
  );
  if (
    !nonEmptyString(name) ||
    !nonEmptyString(file) ||
    !nonEmptyString(owner) ||
    !nonEmptyString(reason)
  )
    throw new Error(
      `${path} holds an entry without non-empty string package, file, name and reason: ${JSON.stringify(value)}. Repair: ${malformedRepair}`,
    );
  return { package: owner, file, name, reason };
}

export function readFlakyTests(root: string): FlakyTest[] {
  const path = join(root, flakyTestsFile);
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return [];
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
