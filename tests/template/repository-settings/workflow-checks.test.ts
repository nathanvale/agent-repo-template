import { expect, test } from "bun:test";
import { workflowChecks } from "../../../src/repository-settings/workflow-checks.ts";

const noRequiredCheck =
  ".github/workflows/ci.yml: gives no required check, since its jobs and matrix rows expand to no job, and repo-settings would leave the branch with no required check. Repair: add a job, or keep at least one strategy.matrix row, in .github/workflows/ci.yml before running repo-settings.";

function matrixWorkflow(
  shards: readonly number[],
  excluded: readonly number[],
): string {
  return [
    "on: [pull_request]",
    "jobs:",
    "  test:",
    "    strategy:",
    "      matrix:",
    `        shard: [${shards.join(", ")}]`,
    ...(excluded.length === 0
      ? []
      : [
          "        exclude:",
          ...excluded.map((shard) => `          - shard: ${String(shard)}`),
        ]),
    "    steps: []",
  ].join("\n");
}

test("W2 a workflow whose jobs map is empty refuses, since it gives no required check", () => {
  expect(() => workflowChecks("on: [pull_request]\njobs: {}\n")).toThrow(
    noRequiredCheck,
  );
});

test("W3 a job whose matrix excludes every row refuses, and the same job with one row left gives that one context", () => {
  expect(() => workflowChecks(matrixWorkflow([1, 2], [1, 2]))).toThrow(
    noRequiredCheck,
  );
  expect(workflowChecks(matrixWorkflow([1, 2], [1]))).toEqual(["test (2)"]);
});

test("W3 for every shard count up to four, excluding every row refuses and leaving any one row gives exactly that row's context", () => {
  for (let count = 1; count <= 4; count += 1) {
    const shards = Array.from({ length: count }, (_, index) => index + 1);
    expect(() => workflowChecks(matrixWorkflow(shards, shards))).toThrow(
      noRequiredCheck,
    );
    for (const kept of shards)
      expect(
        workflowChecks(
          matrixWorkflow(
            shards,
            shards.filter((shard) => shard !== kept),
          ),
        ),
      ).toEqual([`test (${String(kept)})`]);
  }
});
