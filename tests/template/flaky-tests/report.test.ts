import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestCaseRun } from "../../../src/flaky-tests/report.ts";
import {
  flakyTestsFile,
  junitTestRuns,
  readFlakyTests,
} from "../../../src/flaky-tests/report.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const nameCharacters = [..."ab Z9<>&\"'-_.>é😀"];
const outcomes = ["passed", "failed", "skipped"] as const;

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\n", "&#10;");
}

type Generated = { readonly xml: string; readonly expected: TestCaseRun[] };

function generatedReport(random: () => number): Generated {
  const index = (length: number) => Math.floor(random() * length);
  const pickCharacter = () =>
    nameCharacters[index(nameCharacters.length)] ?? "a";
  const pickOutcome = () => outcomes[index(outcomes.length)] ?? "passed";
  const name = () =>
    Array.from({ length: 1 + Math.floor(random() * 8) }, () =>
      pickCharacter(),
    ).join("");
  const expected: TestCaseRun[] = [];
  const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
  lines.push('<testsuites name="bun test" tests="0">');
  for (let fileIndex = 0; fileIndex < 1 + random() * 3; fileIndex += 1) {
    const file = `tests/${name()}.test.ts`;
    lines.push(
      `<testsuite name="${escapeXml(file)}" file="${escapeXml(file)}">`,
    );
    const depth = Math.floor(random() * 3);
    const suites = Array.from({ length: depth }, name);
    for (const suite of suites)
      lines.push(`<testsuite name="${escapeXml(suite)}" tests="1">`);
    for (let caseIndex = 0; caseIndex < random() * 4; caseIndex += 1) {
      const testName = name();
      const outcome = pickOutcome();
      const open = `<testcase name="${escapeXml(testName)}" classname="ignored" file="${escapeXml(file)}" line="1"`;
      if (outcome === "passed") lines.push(`${open} />`);
      else if (outcome === "skipped")
        lines.push(`${open}>`, '<skipped message="TODO" />', "</testcase>");
      else
        lines.push(
          `${open}>`,
          `<failure type="AssertionError" message="${escapeXml("Expected: <x>\n")}">${escapeXml("at <anonymous> (a.ts:1:2)\n")}</failure>`,
          "</testcase>",
        );
      expected.push({ file, name: [...suites, testName].join(" > "), outcome });
    }
    lines.push(...suites.map(() => "</testsuite>"));
    lines.push("</testsuite>");
  }
  lines.push("</testsuites>");
  return { xml: lines.join("\n"), expected };
}

describe("junitTestRuns reads Bun's JUnit report", () => {
  test("recovers every generated test case's file, suite path, name and outcome across 300 seeded reports", () => {
    let checked = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const generated = generatedReport(seededRandom(seed));
      expect(junitTestRuns(generated.xml)).toEqual(generated.expected);
      checked += generated.expected.length;
    }
    expect(checked).toBeGreaterThan(300);
  });

  test("accepts <properties> and <property> blocks inside testsuites, testsuite and testcase", () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<testsuites name="bun test" tests="2" assertions="1" failures="1" skipped="0" time="0.03751">',
      "  <properties>",
      '    <property name="ci" value="true" />',
      '    <property name="runner">linux</property>',
      "  </properties>",
      '  <testsuite name="tests/sample.test.ts" file="tests/sample.test.ts" tests="2" assertions="1" failures="1" skipped="0" time="0.000997" hostname="runner">',
      "    <properties>",
      '      <property name="commit" value="abc123" />',
      "    </properties>",
      '    <testsuite name="outer" file="tests/sample.test.ts" line="2" tests="2" assertions="1" failures="1" skipped="0" time="0" hostname="runner">',
      "      <properties />",
      '      <testcase name="ok" classname="outer" time="0.00002" file="tests/sample.test.ts" line="3" assertions="1">',
      "        <properties>",
      '          <property name="owner" value="ci" />',
      '          <property name="note">ignored text</property>',
      "        </properties>",
      "      </testcase>",
      '      <testcase name="boom" classname="outer" time="0.00002" file="tests/sample.test.ts" line="4" assertions="1">',
      "        <properties>",
      '          <property name="attempt" value="1" />',
      "        </properties>",
      '        <failure type="AssertionError" message="bad">trace</failure>',
      "      </testcase>",
      "    </testsuite>",
      "  </testsuite>",
      "</testsuites>",
    ].join("\n");
    expect(junitTestRuns(xml)).toEqual([
      { file: "tests/sample.test.ts", name: "outer > ok", outcome: "passed" },
      { file: "tests/sample.test.ts", name: "outer > boom", outcome: "failed" },
    ]);
  });

  test.each([
    ["empty string", "", "JUnit report is empty"],
    ["whitespace only", "  \n\t ", "JUnit report is empty"],
    [
      "xml header without root",
      '<?xml version="1.0" encoding="UTF-8"?>',
      "no <testsuites> root element",
    ],
    [
      "truncated mid-tag",
      '<testsuites><testsuite name="a.test.ts"><testcase name="a"',
      "truncated mid-tag",
    ],
    [
      "unclosed testcase",
      '<testsuites><testsuite name="a.test.ts"><testcase name="a">',
      "unclosed <testsuites> element",
    ],
    [
      "unclosed testsuite",
      '<testsuites><testsuite name="a.test.ts"><testcase name="a" />',
      "unclosed <testsuites> element",
    ],
    [
      "unclosed testsuites",
      '<testsuites><testsuite name="a.test.ts"><testcase name="a" /></testsuite>',
      "unclosed <testsuites> element",
    ],
    [
      "unclosed testsuite inside closed testsuites",
      '<testsuites><testsuite name="a.test.ts"><testcase name="a" /></testsuites>',
      "unclosed <testsuite> element",
    ],
    [
      "unclosed testcase inside closed testsuite",
      '<testsuites><testsuite name="a.test.ts"><testcase name="a"></testsuite></testsuites>',
      "unclosed <testcase> element",
    ],
    [
      "trailing unrecognized tag",
      "<testsuites></testsuites><partial>",
      "unexpected <partial> tag",
    ],
    [
      "trailing non-tag markup",
      "<testsuites></testsuites><123>",
      "trailing or unrecognized content",
    ],
    [
      "stray text outside tags",
      "<testsuites>garbage</testsuites>",
      "unexpected content outside tags",
    ],
    [
      "multiple testsuites roots",
      "<testsuites></testsuites><testsuites></testsuites>",
      "more than one <testsuites> root element",
    ],
    [
      "nested testsuites root",
      "<testsuites><testsuites></testsuites></testsuites>",
      "more than one <testsuites> root element",
    ],
    [
      "testsuite outside testsuites",
      '<testsuite name="a.test.ts"></testsuite><testsuites></testsuites>',
      "places <testsuite> outside <testsuites>",
    ],
    [
      "testcase outside testsuite",
      '<testsuites><testcase name="a" /></testsuites>',
      "places <testcase> outside <testsuite>",
    ],
    [
      "unclosed failure inside testcase",
      '<testsuites><testsuite name="a.test.ts"><testcase name="a"><failure>oops</testcase></testsuite></testsuites>',
      "unclosed <failure> element",
    ],
    [
      "unknown tag inside testsuite",
      '<testsuites><testsuite name="a.test.ts"><unknown /><testcase name="a" /></testsuite></testsuites>',
      "unexpected <unknown> tag",
    ],
    [
      "unknown tag inside properties",
      "<testsuites><properties><unknown /></properties></testsuites>",
      "unexpected <unknown> tag",
    ],
    [
      "properties outside testsuites",
      "<properties /><testsuites></testsuites>",
      "places <properties> outside <testsuites>",
    ],
    [
      "property outside properties",
      '<testsuites><property name="commit" value="abc123" /></testsuites>',
      "places <property> outside <properties>",
    ],
    [
      "unclosed properties inside testsuite",
      '<testsuites><testsuite name="a.test.ts"><properties><property name="commit" value="abc123" /></testsuite></testsuites>',
      "unclosed <properties> element",
    ],
  ])(
    "refuses %s instead of returning no flaky tests",
    (_label, xml, message) => {
      expect(() => junitTestRuns(xml)).toThrow(message);
    },
  );
});

describe("readFlakyTests validates recorded-hits/flaky-tests.json", () => {
  test("returns an empty list when the file is absent", () => {
    const root = testFolder("flaky-read-");
    folders.push(root);
    expect(readFlakyTests(root)).toEqual([]);
  });

  test("refuses malformed JSON, missing tests array, bad entries and symlinks with a Repair", () => {
    const root = testFolder("flaky-read-bad-");
    folders.push(root);
    mkdirSync(join(root, "recorded-hits"), { recursive: true });
    const file = join(root, flakyTestsFile);

    writeFileSync(file, "{not json");
    expect(() => readFlakyTests(root)).toThrow(
      "Repair: restore recorded-hits/flaky-tests.json from git, or remove it so the next bun src/cli.ts tests flaky record --all writes it again.",
    );

    writeFileSync(file, JSON.stringify({ wrong: [] }));
    expect(() => readFlakyTests(root)).toThrow('has no "tests" list. Repair:');

    writeFileSync(file, JSON.stringify({ tests: [{ package: "a" }] }));
    expect(() => readFlakyTests(root)).toThrow("Repair:");

    for (const blank of [
      { package: " ", file: "a.test.ts", name: "x", reason: "why" },
      { package: "a", file: "", name: "x", reason: "why" },
      { package: "a", file: "a.test.ts", name: "\t", reason: "why" },
      { package: "a", file: "a.test.ts", name: "x", reason: "  " },
    ]) {
      writeFileSync(file, JSON.stringify({ tests: [blank] }));
      expect(() => readFlakyTests(root)).toThrow("non-empty string");
    }

    const outside = testFolder("flaky-read-outside-");
    folders.push(outside);
    const target = join(outside, "target.json");
    writeFileSync(target, '{ "tests": [] }\n');
    rmSync(file);
    symlinkSync(target, file);
    expect(() => readFlakyTests(root)).toThrow("is a symlink");

    rmSync(file);
    symlinkSync(join(outside, "missing.json"), file);
    expect(() => readFlakyTests(root)).toThrow("is a symlink");
  });
});
