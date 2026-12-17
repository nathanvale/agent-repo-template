import { expect, test } from "bun:test";
import { workflowChecks } from "../../support/workflow-checks.ts";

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

test("matrix expansion allows up to 256 combinations and refuses 257 with a Repair line", () => {
  const sixteen = Array.from({ length: 16 }, (_, index) => index + 1);
  const atCap = [
    "on: [pull_request]",
    "jobs:",
    "  test:",
    "    strategy:",
    "      matrix:",
    `        a: [${sixteen.join(", ")}]`,
    `        b: [${sixteen.join(", ")}]`,
    "    steps: []",
  ].join("\n");
  expect(workflowChecks(atCap)).toHaveLength(256);

  const overCapAxis = [
    "on: [pull_request]",
    "jobs:",
    "  test:",
    "    strategy:",
    "      matrix:",
    `        a: [${Array.from({ length: 257 }, (_, index) => index + 1).join(", ")}]`,
    "    steps: []",
  ].join("\n");
  expect(() => workflowChecks(overCapAxis)).toThrow(/256.*Repair:/);

  const overCapInclude = [atCap]
    .join("\n")
    .replace(
      "    steps: []",
      [
        "        include:",
        "          - a: 99",
        "            b: 99",
        "    steps: []",
      ].join("\n"),
    );
  expect(() => workflowChecks(overCapInclude)).toThrow(/256.*Repair:/);
});

test("colliding duplicate matrix include contexts are refused with a Repair line instead of silently deduplicated", () => {
  const duplicateInclude = [
    "on: [pull_request]",
    "jobs:",
    "  test:",
    "    strategy:",
    "      matrix:",
    "        os: [ubuntu]",
    "        include:",
    "          - os: macos",
    "          - os: macos",
    "    steps: []",
  ].join("\n");
  expect(() => workflowChecks(duplicateInclude)).toThrow(
    /duplicate required check context "test \(macos\)".*Repair:/,
  );
});

test("pull_request.paths, pull_request.paths-ignore, and pull_request_target triggers are refused with Repair lines", () => {
  const withPaths = [
    "on:",
    "  pull_request:",
    "    paths:",
    "      - 'src/**'",
    "jobs:",
    "  check:",
    "    steps: []",
  ].join("\n");
  expect(() => workflowChecks(withPaths)).toThrow(
    /pull_request\.paths.*Repair:/,
  );

  const withPathsIgnore = [
    "on:",
    "  pull_request:",
    "    paths-ignore:",
    "      - 'docs/**'",
    "jobs:",
    "  check:",
    "    steps: []",
  ].join("\n");
  expect(() => workflowChecks(withPathsIgnore)).toThrow(
    /pull_request\.paths-ignore.*Repair:/,
  );

  for (const trigger of [
    "on: pull_request_target",
    "on: [pull_request, pull_request_target]",
    "on:\n  pull_request_target:\n    types: [opened]",
  ]) {
    const workflow = `${trigger}\njobs:\n  check:\n    steps: []\n`;
    expect(() => workflowChecks(workflow)).toThrow(
      /pull_request_target.*Repair:/,
    );
  }
});
