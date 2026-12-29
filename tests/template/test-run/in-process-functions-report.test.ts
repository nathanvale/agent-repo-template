import { describe, expect, test } from "bun:test";
import {
  inProcessFunctionsRecordedList,
  isInProcessScopePath,
  mergeCoverageReports,
  parseCoverageReport,
  parseRecordedInProcessFunctions,
} from "../../../generated-repository/scripts/in-process-functions-report.ts";

function lcovRecord(file: string, found: number, hit: number): string {
  return `TN:\nSF:${file}\nFNF:${found}\nFNH:${hit}\nDA:1,1\nLF:1\nLH:1\nend_of_record\n`;
}

describe("lcov and recorded-list trust-boundary parsing", () => {
  test("parseCoverageReport parses valid records and refuses malformed ones", () => {
    const valid = parseCoverageReport(lcovRecord("src/a.ts", 4, 3));
    expect(valid.kind).toBe("ok");
    if (valid.kind === "ok") {
      expect(valid.records.get("src/a.ts")).toEqual({
        path: "src/a.ts",
        found: 4,
        hit: 3,
        unhit: 1,
      });
    }
    const zero = parseCoverageReport(lcovRecord("src/empty.ts", 0, 0));
    expect(zero.kind).toBe("ok");
    if (zero.kind === "ok")
      expect(zero.records.get("src/empty.ts")).toEqual({
        path: "src/empty.ts",
        found: 0,
        hit: 0,
        unhit: 0,
      });
    const malformedCases = [
      "",
      "end_of_record\n",
      "SF:src/a.ts\nend_of_record\n",
      "SF:src/a.ts\nFNF:1\nFNH:1\n",
      "SF:\nend_of_record\n",
      "SF:src/a.ts\nSF:src/b.ts\nend_of_record\n",
      "SF:src/a.ts\nFNF:2\nFNH:3\nend_of_record\n",
      "SF:src/a.ts\nFNF:2\nend_of_record\n",
      "SF:src/a.ts\nFNH:1\nend_of_record\n",
      "SF:src/a.ts\nFNF:1\nFNF:2\nFNH:1\nend_of_record\n",
      "SF:src/a.ts\nFNF:2\nFNH:1\nFNH:2\nend_of_record\n",
      "SF:src/a.ts\nFNF:-1\nFNH:0\nend_of_record\n",
      "SF:src/a.ts\nBADTAG:1\nend_of_record\n",
      "not-a-tag-line\n",
    ];
    for (const sample of malformedCases) {
      expect(parseCoverageReport(sample).kind, sample).toBe("malformed");
    }
  });

  test("mergeCoverageReports keeps maximum found and hit counts across disjoint reports", () => {
    const first = parseCoverageReport(lcovRecord("src/a.ts", 5, 2));
    const second = parseCoverageReport(
      `${lcovRecord("src/a.ts", 5, 4)}${lcovRecord("src/b.ts", 2, 2)}`,
    );
    expect(first.kind).toBe("ok");
    expect(second.kind).toBe("ok");
    if (first.kind === "ok" && second.kind === "ok") {
      const merged = mergeCoverageReports([first.records, second.records]);
      expect(merged.get("src/a.ts")).toEqual({
        path: "src/a.ts",
        found: 5,
        hit: 4,
        unhit: 1,
      });
      expect(merged.get("src/b.ts")?.unhit).toBe(0);
    }
  });

  test("isInProcessScopePath matches source roots and excludes tests and declarations", () => {
    expect(isInProcessScopePath("src/a.ts")).toBe(true);
    expect(isInProcessScopePath("scripts/a.ts")).toBe(true);
    expect(isInProcessScopePath("generated-repository/scripts/a.ts")).toBe(
      true,
    );
    expect(isInProcessScopePath("config/rules.mjs")).toBe(true);
    expect(isInProcessScopePath("packages/demo/src/cli.ts")).toBe(true);
    expect(isInProcessScopePath("tests/a.test.ts")).toBe(false);
    expect(isInProcessScopePath("src/a.d.ts")).toBe(false);
    expect(isInProcessScopePath("docs/readme.md")).toBe(false);
    expect(isInProcessScopePath("packages/a/src/b.stories.tsx")).toBe(false);
    expect(isInProcessScopePath("packages/a/src/b.stories.ts")).toBe(false);
    expect(isInProcessScopePath("packages/a/src/b-stories.ts")).toBe(true);
  });

  test("parseRecordedInProcessFunctions and inProcessFunctionsRecordedList validate shapes", () => {
    const good = JSON.stringify({
      about: "recorded",
      files: {
        "src/a.ts": { unhit: 2, reason: "#513" },
        "src/b.ts": { absent: true, reason: "#513", approved: "#513" },
      },
    });
    expect(parseRecordedInProcessFunctions(good, "list.json").kind).toBe("ok");
    expect(inProcessFunctionsRecordedList.entries("list.json", good)).toEqual([
      {
        identity: '["src/a.ts"]',
        label: "a recorded in-process unhit function count for src/a.ts",
        size: 2,
        approved: undefined,
        path: "src/a.ts",
      },
      {
        identity: '["src/b.ts"]',
        label: "a recorded absent in-process coverage hit for src/b.ts",
        size: Number.MAX_SAFE_INTEGER,
        approved: "#513",
        path: "src/b.ts",
      },
    ]);
    for (const bad of [
      "{",
      "[]",
      '{"extra":1,"files":{}}',
      '{"files":[]}',
      '{"files":{"src/a.ts":1}}',
      '{"files":{"src/a.ts":{"unhit":0,"reason":"r"}}}',
      '{"files":{"src/a.ts":{"absent":true,"unhit":1,"reason":"r"}}}',
      '{"files":{"src/a.ts":{"unhit":1,"reason":""}}}',
      '{"files":{"src/a.ts":{"unhit":1,"reason":"r","extra":1}}}',
      '{"files":{"src/a.ts":{"unhit":1,"reason":"r","approved":5}}}',
      '{"about":123,"files":{}}',
      '{"files":{"../outside.ts":{"unhit":1,"reason":"r"}}}',
      '{"files":{"/abs/a.ts":{"unhit":1,"reason":"r"}}}',
    ]) {
      expect(parseRecordedInProcessFunctions(bad, "list.json").kind, bad).toBe(
        "invalid",
      );
      expect(() =>
        inProcessFunctionsRecordedList.entries("list.json", bad),
      ).toThrow("list.json is not ");
    }
  });
});
