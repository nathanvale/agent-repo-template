import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  formatRefusalLine,
  inProcessFunctionsRecordedList,
  judgeInProcessFunctions,
  runCheckInProcessFunctions,
} from "../../../generated-repository/scripts/check-in-process-functions.ts";
import {
  IN_PROCESS_DOCS_URL,
  IN_PROCESS_FUNCTIONS_FILE,
  isInProcessScopePath,
  mergeCoverageReports,
  parseCoverageReport,
  parseRecordedInProcessFunctions,
} from "../../../generated-repository/scripts/in-process-functions-report.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();

function lcovRecord(file: string, found: number, hit: number): string {
  return `TN:\nSF:${file}\nFNF:${found}\nFNH:${hit}\nDA:1,1\nLF:1\nLH:1\nend_of_record\n`;
}

function repoWithBase(
  files: Readonly<Record<string, string>>,
  recorded?: object,
): { readonly root: string; readonly base: string } {
  const root = folder("in-process-functions-");
  initRepository(root);
  const initial: Record<string, string> = { ...files };
  if (recorded !== undefined)
    initial[IN_PROCESS_FUNCTIONS_FILE] =
      `${JSON.stringify(recorded, null, 2)}\n`;
  commitIn(root, "base", initial);
  const base = git(root, "rev-parse", "HEAD");
  return { root, base };
}

function runGate(
  root: string,
  base: string,
  extraArgs: readonly string[] = [],
): { readonly code: number; readonly stderr: string } {
  const chunks: string[] = [];
  const code = runCheckInProcessFunctions(
    ["--base", base, "--root", root, ...extraArgs],
    {
      cwd: root,
      env: gitEnv,
      writeStderr: (text) => chunks.push(text),
    },
  );
  return { code, stderr: chunks.join("") };
}

describe("lcov completeness under bun test --parallel=2", () => {
  test(
    "one bun test --parallel=2 run writes a single lcov.info naming every source file imported across parallel test files, with no leftover .tmp",
    async () => {
      const root = folder("in-process-lcov-complete-");
      write(
        root,
        "bunfig.toml",
        [
          "[test]",
          "coverage = true",
          'coverageReporter = ["lcov"]',
          'coverageDir = ".coverage"',
          'coveragePathIgnorePatterns = ["tests/**"]',
          "",
        ].join("\n"),
      );
      write(root, "src/alpha.ts", "export function alpha() { return 1; }\n");
      write(
        root,
        "src/beta.ts",
        "export function beta() { return 2; }\nexport function betaUnused() { return 3; }\n",
      );
      write(
        root,
        "tests/alpha.test.ts",
        'import { expect, test } from "bun:test";\nimport { alpha } from "../src/alpha.ts";\ntest("a", () => { expect(alpha()).toBe(1); });\n',
      );
      write(
        root,
        "tests/beta.test.ts",
        'import { expect, test } from "bun:test";\nimport { beta } from "../src/beta.ts";\ntest("b", () => { expect(beta()).toBe(2); });\n',
      );
      const ran = await spawnBounded(
        [process.execPath, "test", "--parallel=2"],
        {
          cwd: root,
          env: { ...inherited(), NO_COLOR: "1" },
          processGroup: true,
        },
      );
      expect(ran.exit, `${ran.stderr}${ran.stdout}`).toBe(0);
      const reportPath = join(root, ".coverage/lcov.info");
      expect(existsSync(reportPath)).toBe(true);
      const parsed = parseCoverageReport(readFileSync(reportPath, "utf8"));
      expect(parsed.kind).toBe("ok");
      if (parsed.kind === "ok") {
        expect([...parsed.records.keys()].toSorted()).toEqual([
          "src/alpha.ts",
          "src/beta.ts",
        ]);
        expect(parsed.records.get("src/alpha.ts")?.unhit).toBe(0);
        const beta = parsed.records.get("src/beta.ts");
        expect(beta).toBeDefined();
        if (beta !== undefined) {
          expect(beta.found).toBeGreaterThanOrEqual(2);
          expect(beta.hit).toBeLessThan(beta.found);
          expect(beta.unhit).toBe(beta.found - beta.hit);
        }
      }
    },
    processWatchdog(2),
  );
});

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

  test("mergeCoverageReports keeps maximum found and hit counts across shards", () => {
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

describe("check-in-process-functions refusals and positive controls", () => {
  test("refuses a leftover .lcov.info.*.tmp beside the report as incomplete, even alongside a workspace report", () => {
    const { root, base } = repoWithBase({
      "src/a.ts": "export const a = 1;\n",
    });
    write(
      root,
      "packages/demo/.coverage/lcov.info",
      lcovRecord("src/cli.ts", 1, 1),
    );
    write(root, ".coverage/.lcov.info.95f1572b3ea1931f.tmp", "partial");
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain("incomplete coverage report");
    expect(result.stderr).toContain(".lcov.info.95f1572b3ea1931f.tmp");
    expect(result.stderr).toContain("Repair:");
    expect(result.stderr).toContain(IN_PROCESS_DOCS_URL);
  });

  test("refuses a missing or unreadable report, never reading it as nothing changed", () => {
    const { root, base } = repoWithBase({
      "src/a.ts": "export const a = 1;\n",
    });
    commitIn(root, "change source", { "src/a.ts": "export const a = 2;\n" });
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain("missing or unreadable");
    expect(result.stderr).toContain("never read as nothing changed");
    expect(result.stderr).toContain("Repair:");
    expect(result.stderr).toContain(IN_PROCESS_DOCS_URL);
  });

  test("refuses a malformed coverage report", () => {
    const { root, base } = repoWithBase({
      "src/a.ts": "export const a = 1;\n",
    });
    write(root, ".coverage/lcov.info", "SF:src/a.ts\nFNF:2\n");
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain("is malformed");
    expect(result.stderr).toContain("Repair:");
  });

  test("refuses a changed source file absent from the report", () => {
    const { root, base } = repoWithBase({
      "src/a.ts": "export function a() { return 1; }\n",
      "src/b.ts": "export function b() { return 2; }\n",
    });
    commitIn(root, "change b", {
      "src/b.ts": "export function b() { return 3; }\n",
    });
    write(root, ".coverage/lcov.info", lcovRecord("src/a.ts", 1, 1));
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      "src/b.ts is absent from the coverage report",
    );
    expect(result.stderr).toContain(
      "add a test that imports and calls this file's functions",
    );
    expect(result.stderr).toContain(IN_PROCESS_DOCS_URL);
  });

  test("refuses a changed source file whose unhit count exceeds its recorded count", () => {
    const { root, base } = repoWithBase(
      { "src/a.ts": "export function a() { return 1; }\n" },
      {
        about: "recorded",
        files: { "src/a.ts": { unhit: 1, reason: "#513" } },
      },
    );
    commitIn(root, "change a", {
      "src/a.ts": "export function a() { return 2; }\n",
    });
    write(root, ".coverage/lcov.info", lcovRecord("src/a.ts", 3, 1));
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      "src/a.ts has 2 unhit function(s) (1/3 hit; recorded 1",
    );
    expect(result.stderr).toContain("Repair:");
  });

  test("refuses a new source file with any unhit function", () => {
    const { root, base } = repoWithBase({
      "src/existing.ts": "export function a() { return 1; }\n",
    });
    commitIn(root, "add new file", {
      "src/added.ts": "export function added() { return 1; }\n",
    });
    write(
      root,
      ".coverage/lcov.info",
      `${lcovRecord("src/existing.ts", 1, 1)}${lcovRecord("src/added.ts", 2, 1)}`,
    );
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain(
      "new file src/added.ts has 1 unhit function(s) (1/2 hit; new files allow 0",
    );
    expect(result.stderr).toContain("Repair:");
  });

  test("refuses stale recorded entries when a file is deleted, covered, or drops unhit count", () => {
    const { root, base } = repoWithBase(
      {
        "src/gone.ts": "export const g = 1;\n",
        "src/was-absent.ts": "export const w = 1;\n",
        "src/improved.ts": "export const i = 1;\n",
      },
      {
        about: "recorded",
        files: {
          "src/gone.ts": { unhit: 1, reason: "#513" },
          "src/was-absent.ts": { absent: true, reason: "#513" },
          "src/improved.ts": { unhit: 3, reason: "#513" },
        },
      },
    );
    rmSync(join(root, "src/gone.ts"));
    commitIn(root, "touch was-absent", {
      "src/was-absent.ts": "export const w = 2;\n",
    });
    write(
      root,
      ".coverage/lcov.info",
      `${lcovRecord("src/was-absent.ts", 2, 1)}${lcovRecord("src/improved.ts", 4, 3)}`,
    );
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain("src/gone.ts, which no longer exists");
    expect(result.stderr).toContain(
      "src/was-absent.ts as absent, but the coverage report now covers it",
    );
    expect(result.stderr).not.toContain("recorded 0");
    expect(result.stderr).toContain(
      "records 3 unhit function(s) for src/improved.ts, which now has 1",
    );
  });

  test("admits a change that touches only tests/ or docs, with or without a coverage report", () => {
    const { root, base } = repoWithBase({
      "src/a.ts": "export function a() { return 1; }\n",
      "docs/guide.md": "# Guide\n",
    });
    commitIn(root, "docs and tests only", {
      "docs/guide.md": "# Updated guide\n",
      "tests/guide.test.ts":
        'import { test } from "bun:test";\ntest("ok", () => {});\n',
    });
    const withoutReport = runGate(root, base);
    expect(withoutReport.code, withoutReport.stderr).toBe(0);
    expect(withoutReport.stderr).toBe("");
    write(root, ".coverage/lcov.info", lcovRecord("src/a.ts", 1, 1));
    const result = runGate(root, base);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
  });

  test("admits a changed file within its recorded count, supports --record, and discovers workspace reports", () => {
    const { root, base } = repoWithBase({
      "packages/alpha/src/a.ts": "export function a() { return 1; }\n",
      "packages/demo/src/cli.ts": "export function cli() { return 1; }\n",
      "src/uncovered.ts": "export function u() { return 2; }\n",
    });
    write(
      root,
      "packages/alpha/.coverage/lcov.info",
      lcovRecord("src/a.ts", 1, 1),
    );
    write(
      root,
      "packages/demo/.coverage/lcov.info",
      lcovRecord("src/cli.ts", 2, 1),
    );
    const recordedRun = runGate(root, base, [
      "--record",
      "--reason",
      "#513 test",
      "--approved",
      "#513",
    ]);
    expect(recordedRun.code, recordedRun.stderr).toBe(0);
    const parsedRecorded = parseRecordedInProcessFunctions(
      readFileSync(join(root, IN_PROCESS_FUNCTIONS_FILE), "utf8"),
      IN_PROCESS_FUNCTIONS_FILE,
    );
    expect(parsedRecorded.kind).toBe("ok");
    if (parsedRecorded.kind === "ok") {
      expect([...parsedRecorded.files.entries()]).toEqual([
        [
          "packages/demo/src/cli.ts",
          { kind: "unhit", unhit: 1, reason: "#513 test", approved: "#513" },
        ],
        [
          "src/uncovered.ts",
          { kind: "absent", reason: "#513 test", approved: "#513" },
        ],
      ]);
    }
    commitIn(root, "edit within recorded", {
      "packages/demo/src/cli.ts": "export function cli() { return 2; }\n",
      "src/uncovered.ts": "export function u() { return 3; }\n",
    });
    const passed = runGate(root, base);
    expect(passed.code, passed.stderr).toBe(0);
    expect(passed.stderr).toBe("");
    write(root, "shard-1.info", lcovRecord("packages/demo/src/cli.ts", 2, 1));
    const explicitReport = runGate(root, base, ["--report", "shard-1.info"]);
    expect(explicitReport.code, explicitReport.stderr).toBe(0);
  });

  test("refuses invalid recorded JSON, missing flag values, and unknown CLI flags", () => {
    const { root, base } = repoWithBase({
      "src/a.ts": "export const a = 1;\n",
    });
    write(root, ".coverage/lcov.info", lcovRecord("src/a.ts", 1, 1));
    write(root, IN_PROCESS_FUNCTIONS_FILE, "{bad");
    const badRecorded = runGate(root, base);
    expect(badRecorded.code, badRecorded.stderr).toBe(1);
    expect(badRecorded.stderr).toContain("is not valid JSON");
    const badArg = runGate(root, base, ["--nope"]);
    expect(badArg.code, badArg.stderr).toBe(1);
    expect(badArg.stderr).toContain("unknown argument");
    const missingVal = runGate(root, base, ["--report"]);
    expect(missingVal.code, missingVal.stderr).toBe(1);
    expect(missingVal.stderr).toContain("missing value for --report");
    expect(missingVal.stderr).toContain(IN_PROCESS_DOCS_URL);
    expect(
      formatRefusalLine({ kind: "missing-report", message: "missing" }),
    ).toBe(`check:in-process-functions: missing (${IN_PROCESS_DOCS_URL})`);
    expect(
      judgeInProcessFunctions({
        coverage: new Map(),
        recorded: new Map(),
        changedPaths: [],
        basePaths: new Set(),
        fileExists: () => true,
      }),
    ).toEqual([]);
  });
});
