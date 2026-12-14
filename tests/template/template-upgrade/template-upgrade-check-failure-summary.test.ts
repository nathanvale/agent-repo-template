import { expect, test } from "bun:test";
import { formatCheckFailureSummary } from "../../../src/shared/check-failure-summary.ts";

test("check failure summary puts failing test names first, preserves multibyte UTF-8 on truncation, and falls back to raw tail for non-test errors", () => {
  const testOutput = [
    "$ turbo run build test --output-logs=errors-only",
    "test: pass test A",
    "test: pass test B",
    "test: (fail) template upgrade handles preload [42.10ms]",
    "test: error: expect(received).toBe(expected)",
    "test:  1 fail",
    "test: Ran 25 tests across 4 files.",
  ].join("\n");

  const formattedTests = formatCheckFailureSummary({
    output: testOutput,
    maxTailBytes: 120,
  });
  expect(formattedTests.startsWith("Failing tests:\n")).toBe(true);
  expect(formattedTests).toContain(
    "test: (fail) template upgrade handles preload",
  );
  expect(formattedTests).toContain("test:  1 fail");
  expect(formattedTests).toContain("... (truncated)");

  const multibyteOutput = `${"🚀".repeat(40)} tail-end`;
  const formattedUtf8 = formatCheckFailureSummary({
    output: multibyteOutput,
    maxTailBytes: 25,
  });
  expect(formattedUtf8.startsWith("... (truncated)\n")).toBe(true);
  const utf8Tail = formattedUtf8.slice("... (truncated)\n".length);
  expect(utf8Tail.includes("\uFFFD")).toBe(false);
  expect(new TextEncoder().encode(utf8Tail).byteLength).toBeLessThanOrEqual(25);
  expect(utf8Tail).toEndWith("tail-end");

  const lintOutput = [
    "$ bun run lint",
    "src/app.ts",
    "  12:5  error  Unexpected any  @typescript-eslint/no-explicit-any",
    "1 problem (1 error, 0 warnings)",
  ].join("\n");
  const formattedLint = formatCheckFailureSummary({ output: lintOutput });
  expect(formattedLint).toContain("@typescript-eslint/no-explicit-any");
  expect(formattedLint).toContain("Unexpected any");
  expect(formattedLint).not.toContain("Failing tests:");
  expect(formattedLint).not.toContain("... (truncated)");
});
