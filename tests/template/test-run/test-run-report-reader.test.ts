import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  countFiles,
  passBunOutput,
  type ReportedFile,
  readTestRunReport,
  readTestRunReportAt,
  reportEntryKind,
  skippedTestLines,
  testCountOf,
} from "../../support/test-run-report.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();

type Case = { readonly name: string; readonly state: "ran" | "skip" | "todo" };
type Suite = {
  readonly name: string;
  readonly cases: readonly Case[];
  readonly suites: readonly Suite[];
};

const awkwardTitles: readonly [string, ...string[]] = [
  'quotes "q" & <tags>',
  "plain",
  "deeper > path",
  "needs loopback [skip: no loopback here]",
  "apostrophe's [skip: it's late]",
  "[skip: ] empty reason",
];

function escaped(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function suiteFrom(next: () => number, depth: number, at: string): Suite {
  const pick = <T>(items: readonly [T, ...T[]]): T =>
    items[Math.floor(next() * items.length)] ?? items[0];
  const states = ["ran", "skip", "todo"] as const;
  return {
    name: `${at} ${pick(awkwardTitles)}`,
    cases: Array.from({ length: Math.floor(next() * 3) }, (_, index) => ({
      name: `${at}.${index} ${pick(awkwardTitles)}`,
      state: pick(states),
    })),
    suites:
      depth >= 3
        ? []
        : Array.from({ length: Math.floor(next() * 3) }, (_, index) =>
            suiteFrom(next, depth + 1, `${at}.s${index}`),
          ),
  };
}

function caseXml(test: Case, file: string): string {
  const open = `<testcase name="${escaped(test.name)}" classname="" time="0" file="${file}" line="1" assertions="0"`;
  if (test.state === "ran") return `${open} />`;
  const skipped =
    test.state === "todo" ? '<skipped message="TODO" />' : "<skipped />";
  return `${open}>\n${skipped}\n</testcase>`;
}

function suiteTestCount(suite: Suite): number {
  return (
    suite.cases.length +
    suite.suites.reduce((sum, inner) => sum + suiteTestCount(inner), 0)
  );
}

function suiteXml(suite: Suite, file: string): string {
  return [
    `<testsuite name="${escaped(suite.name)}" file="${file}" tests="${suiteTestCount(suite)}">`,
    ...suite.cases.map((test) => caseXml(test, file)),
    ...suite.suites.map((inner) => suiteXml(inner, file)),
    "</testsuite>",
  ].join("\n");
}

const reasonOf = (title: string) =>
  /\[skip: ([^\]]*\S[^\]]*)\]$/.exec(title)?.[1];

function expectedFile(file: string, top: Suite): ReportedFile {
  const tests: {
    readonly path: readonly string[];
    readonly state: Case["state"];
  }[] = [];
  const walk = (suite: Suite, path: readonly string[]) => {
    for (const test of suite.cases)
      tests.push({ path: [...path, test.name], state: test.state });
    for (const inner of suite.suites) walk(inner, [...path, inner.name]);
  };
  walk(top, []);
  const skipped = (state: Case["state"]) =>
    tests
      .filter((test) => test.state === state)
      .map(({ path }) => ({
        title: path.join(" > "),
        reason: path
          .toReversed()
          .map(reasonOf)
          .find((found) => found !== undefined),
      }));
  return {
    file,
    tests: tests.length,
    skips: skipped("skip"),
    todos: skipped("todo"),
  };
}

test("a generated JUnit report of nested suites reads back as each file's tests, skips and todos, with entities decoded and the nearest skip reason", () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const next = seeded(seed);
    const files = Array.from(
      { length: 1 + Math.floor(next() * 3) },
      (_, index) => ({
        file: `tests/f${index}.test.ts`,
        top: {
          ...suiteFrom(next, 0, `${seed}.${index}`),
          name: `tests/f${index}.test.ts`,
        },
      }),
    );
    const totalTests = files.reduce(
      (sum, { top }) => sum + suiteTestCount(top),
      0,
    );
    const text = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<testsuites name="bun test" tests="${totalTests}" assertions="0" failures="2" skipped="0" time="0">`,
      ...files.map(({ file, top }) => suiteXml(top, file)),
      "</testsuites>",
    ].join("\n");
    expect({ seed, report: readTestRunReport(text) }).toEqual({
      seed,
      report: {
        kind: "read",
        tests: totalTests,
        failures: 2,
        files: files.map(({ file, top }) => expectedFile(file, top)),
      },
    });
  }
});

const nested = `import { describe, expect, test } from "bun:test";
describe("outer <a> & \\"q\\"", () => {
  describe["skipIf"](true)("deeper > needs-loopback [skip: no loopback]", () => {
    test("inner", () => {});
  });
  test("runs", () => { expect(1).toBe(1); });
  test["todo"]("later [skip: not built]");
});
test["skip"]("top skip", () => {});
`;

test(
  "a real Bun JUnit report reads as the skipped describe's reason on its inner test, the todo's own reason, and a skip with none",
  async () => {
    const root = folder("test-run-report-reader-");
    write(root, "tests/nested.test.ts", nested);
    const report = join(root, "junit.xml");
    const run = await spawnBounded(
      [
        process.execPath,
        "test",
        "./tests/nested.test.ts",
        "--reporter=junit",
        `--reporter-outfile=${report}`,
      ],
      { cwd: root },
    );
    const read = readTestRunReportAt(report);
    expect({ exit: run.exit, read }).toEqual({
      exit: 0,
      read: {
        kind: "read",
        tests: 4,
        failures: 0,
        files: [
          {
            file: "tests/nested.test.ts",
            tests: 4,
            skips: [
              {
                title:
                  'outer <a> & "q" > deeper > needs-loopback [skip: no loopback] > inner',
                reason: "no loopback",
              },
              { title: "top skip", reason: undefined },
            ],
            todos: [
              {
                title: 'outer <a> & "q" > later [skip: not built]',
                reason: "not built",
              },
            ],
          },
        ],
      },
    });
    expect(read.kind === "read" ? skippedTestLines(read) : []).toEqual([
      'Skipped: tests/nested.test.ts: outer <a> & "q" > deeper > needs-loopback [skip: no loopback] > inner (reason: no loopback)',
      "Skipped: tests/nested.test.ts: top skip (reason: none given)",
      'Todo: tests/nested.test.ts: outer <a> & "q" > later [skip: not built] (reason: not built)',
    ]);
  },
  processWatchdog(1),
);

const encoder = new TextEncoder();

function streamOf(
  parts: readonly string[],
  failure?: Error,
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      if (failure === undefined) controller.close();
      else controller.error(failure);
    },
  });
}

test("a summary line split across the last two chunks is read even when the write of the last chunk is still pending when the grace ends", async () => {
  const parts = [
    " 1 pass\n 0 fail\nRan 2 tests acr",
    "oss 2 files. [3.00ms]\n",
  ];
  const relayed: string[] = [];
  const summary = await passBunOutput(streamOf(parts), 50, async (chunk) => {
    relayed.push(new TextDecoder().decode(chunk));
    if (relayed.length === parts.length) await new Promise(() => {});
  })();
  expect({ summary, relayed }).toEqual({
    summary: { kind: "read", files: 2 },
    relayed: parts,
  });
});

test("an output that holds only an empty chunk ends the relay with no summary line to read", async () => {
  expect(await passBunOutput(streamOf([""]), 1_000)()).toEqual({
    kind: "unreadable",
  });
});

test("a write that fails ends the relay as unrelayed, with the write's error as its cause, never as a clean end", async () => {
  const summary = await passBunOutput(
    streamOf(["Ran 1 test across 1 file.\n"]),
    1_000,
    () => Promise.reject(new Error("EPIPE: broken pipe, write")),
  )();
  expect(summary).toEqual({
    kind: "unrelayed",
    cause: "EPIPE: broken pipe, write",
  });
});

test("a read that fails ends the relay as unrelayed, with the read's error as its cause, never as a clean end", async () => {
  const summary = await passBunOutput(
    streamOf(["Ran 1 test across 1 file.\n"], new Error("stream reset")),
    1_000,
    () => Promise.resolve(),
  )();
  expect(summary).toEqual({ kind: "unrelayed", cause: "stream reset" });
});

test("a pending write when the grace ends, before the summary line was read, ends the relay as cut short, never as a missing summary", async () => {
  const summary = await passBunOutput(
    streamOf([" 1 pass\n", "Ran 1 test across 1 file.\n"]),
    50,
    () => new Promise(() => {}),
  )();
  expect(summary).toEqual({ kind: "cut short" });
});

const reportedFile = (file: string): ReportedFile => ({
  file,
  tests: 1,
  skips: [],
  todos: [],
});

test("a report listing more files than bun test says it ran is refused as extra, never read as complete", () => {
  const report = {
    kind: "read",
    tests: 2,
    failures: 0,
    files: [reportedFile("tests/a.test.ts"), reportedFile("tests/b.test.ts")],
  } as const;
  expect(
    countFiles(report, { kind: "read", files: 1 }, { args: [], cwd: "/" }),
  ).toEqual({ kind: "extra", ran: 1, listed: 2 });
});

test("a file that a Bun 1.5.0 report lists with no test counts as a file that ran no test", () => {
  const read = readTestRunReport(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.002">
  <testsuite name="tests/a.test.ts" file="tests/a.test.ts" tests="1" assertions="1" failures="0" skipped="0" time="0.001">
    <testcase name="ok" classname="" time="0.00004" file="tests/a.test.ts" line="1" assertions="1" />
  </testsuite>
  <testsuite name="tests/b.test.ts" file="tests/b.test.ts" tests="0" assertions="0" failures="0" skipped="0" time="0.0001">
    <properties>
      <property name="commit" value="abc" />
    </properties>
  </testsuite>
</testsuites>`);
  if (read.kind !== "read") throw new Error("the report is unreadable");
  expect(
    countFiles(read, { kind: "read", files: 2 }, { args: [], cwd: "/" }),
  ).toEqual({ kind: "short", ran: 2, listed: 1, named: [] });
});

const truncated = (body: string) =>
  `<testsuites name="bun test" tests="1" failures="0">${body}</testsuites>`;

test("a report whose root counts match but whose testcase never closes is unreadable", () => {
  expect(
    readTestRunReport(
      truncated(
        '<testsuite name="a.test.ts" file="a.test.ts"><testcase name="runs"></testsuite>',
      ),
    ),
  ).toEqual({ kind: "unreadable" });
});

test("a report whose root counts match but whose testsuite never closes is unreadable", () => {
  expect(
    readTestRunReport(
      truncated(
        '<testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="runs" />',
      ),
    ),
  ).toEqual({ kind: "unreadable" });
});

test.each<[string, string]>([
  [
    "root tests count disagrees with testcase count",
    '<testsuites tests="2" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="a" /></testsuite></testsuites>',
  ],
  [
    "testsuite tests count disagrees with testcase count",
    '<testsuites tests="1" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="2"><testcase name="a" /></testsuite></testsuites>',
  ],
  [
    "orphan testcase outside testsuite",
    '<testsuites tests="1" failures="0"><testcase name="a" /></testsuites>',
  ],
  [
    "testsuite nested inside testcase",
    '<testsuites tests="1" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="a"><testsuite name="b" tests="0"></testsuite></testcase></testsuite></testsuites>',
  ],
  [
    "unclosed skipped",
    '<testsuites tests="1" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="a"><skipped></testcase></testsuite></testsuites>',
  ],
  [
    "unclosed failure",
    '<testsuites tests="1" failures="1"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="a"><failure>x</testcase></testsuite></testsuites>',
  ],
  [
    "unclosed error",
    '<testsuites tests="1" failures="1"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="a"><error>x</testcase></testsuite></testsuites>',
  ],
  [
    "unclosed system-out",
    '<testsuites tests="1" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="a"><system-out>x</testcase></testsuite></testsuites>',
  ],
  [
    "unclosed system-err",
    '<testsuites tests="1" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="a"><system-err>x</testcase></testsuite></testsuites>',
  ],
  [
    "self-closing testsuite",
    '<testsuites tests="0" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="0" /></testsuites>',
  ],
  [
    "stray closing testsuites",
    '<testsuites tests="0" failures="0"></testsuites><testsuites tests="0" failures="0"></testsuites>',
  ],
  [
    "code point above 0x10FFFF in hex",
    '<testsuites tests="1" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="&#x110000;" /></testsuite></testsuites>',
  ],
  [
    "code point above 0x10FFFF in decimal",
    '<testsuites tests="1" failures="0"><testsuite name="a.test.ts" file="a.test.ts" tests="1"><testcase name="&#1114112;" /></testsuite></testsuites>',
  ],
])("malformed JUnit (%s) reads as unreadable", (_label, xml) => {
  expect(readTestRunReport(xml)).toEqual({ kind: "unreadable" });
});

test("passBunOutput cancels the reader when write fails, releases its lock, and bounds a hanging cancel", async () => {
  let cancelled = false;
  const failingStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode("Ran 1 test across 1 file.\n"));
    },
    cancel() {
      cancelled = true;
    },
  });
  const failed = await passBunOutput(failingStream, 50, () =>
    Promise.reject(new Error("EPIPE")),
  )();
  expect({ failed, cancelled, locked: failingStream.locked }).toEqual({
    failed: { kind: "unrelayed", cause: "EPIPE" },
    cancelled: true,
    locked: false,
  });

  const hangingCancel = new ReadableStream<Uint8Array>({
    cancel() {
      return new Promise<void>(() => {});
    },
  });
  const started = Date.now();
  const hung = await passBunOutput(hangingCancel, 30)();
  expect({
    hung,
    bounded: Date.now() - started < 1_000,
    locked: hangingCancel.locked,
  }).toEqual({
    hung: { kind: "unreadable" },
    bounded: true,
    locked: false,
  });
});

test("passBunOutput handles a surrogate pair spanning the 65536-char held tail without throwing or corrupting summary parsing", async () => {
  const longLine = `${"a".repeat(100)}\u{1F600}${"b".repeat(65_535)}\nRan 1 test across 1 file.\n`;
  const summary = await passBunOutput(streamOf([longLine]), 1_000, () =>
    Promise.resolve(),
  )();
  expect(summary).toEqual({ kind: "read", files: 1 });
});

test("a path whose lstat fails for a reason other than a missing entry reads as unreadable with its cause, never thrown", () => {
  const root = folder("test-run-entry-");
  write(root, "file", "");
  const path = join(root, "file", "inside");
  expect(reportEntryKind(path)).toEqual({
    kind: "unreadable",
    path,
    cause: `ENOTDIR: not a directory, lstat '${path}'`,
  });
});

test("a file's test count leaves out its skipped and todo tests, so a test turned into a skip counts as removed", () => {
  const skipped = { title: "s", reason: "why" };
  const file = (tests: number, skips: number, todos: number): ReportedFile => ({
    file: "tests/a.test.ts",
    tests,
    skips: Array.from({ length: skips }, () => skipped),
    todos: Array.from({ length: todos }, () => skipped),
  });
  expect([
    testCountOf(file(0, 0, 0)),
    testCountOf(file(3, 0, 0)),
    testCountOf(file(3, 1, 0)),
    testCountOf(file(3, 0, 1)),
    testCountOf(file(3, 2, 1)),
  ]).toEqual([0, 3, 2, 2, 0]);
});
