import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { junitUploadReading } from "../../support/hosted-check-test-reports.ts";

const shippedWorkflows: readonly (readonly [string, number])[] = [
  [".github/workflows/ci.yml", 1],
  ["generated-repository/hosted-check/ci.yml", 1],
  ["generated-repository/overlay/.github/workflows/hosted-check.yml", 1],
];

test.each(shippedWorkflows)(
  "E1 %s uploads its JUnit report with if-no-files-found: warn, so an empty-diff pull request does not fail on a missing report",
  (path, uploads) => {
    expect(
      junitUploadReading(readFileSync(join(ROOT, path), "utf8"), path),
    ).toEqual({ uploads, problems: [] });
  },
);

test("E1 negative control: a workflow whose JUnit upload says if-no-files-found: error is refused, naming the job", () => {
  const path = "generated-repository/hosted-check/ci.yml";
  const shipped = readFileSync(join(ROOT, path), "utf8");
  const warn = "          if-no-files-found: warn\n";
  expect(shipped.split(warn).length).toBe(2);
  expect(
    junitUploadReading(
      shipped.replace(warn, "          if-no-files-found: error\n"),
      "fixture ci.yml",
    ),
  ).toEqual({
    uploads: 1,
    problems: [
      'fixture ci.yml job "check" uploads its JUnit report with if-no-files-found: error, so a pull request whose diff selects no test task fails on a report it never needed. Repair: set if-no-files-found: warn on that step in fixture ci.yml; a test run that starts and writes no report still fails through the Test run\'s own refusal.',
    ],
  });
});
