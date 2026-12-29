import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkWorkflowFiles } from "../../../scripts/toolchain-workflows.ts";
import { readToolchain } from "../../../scripts/check-toolchain.ts";

const ROOT = resolve(import.meta.dir, "../../..");
const WORKFLOW_PATH = ".github/workflows/latest-bun-check.yml";

type WorkflowDoc = {
  readonly name?: unknown;
  readonly on?: Record<string, unknown>;
  readonly permissions?: Record<string, unknown>;
  readonly env?: Record<string, unknown>;
  readonly jobs?: Record<
    string,
    {
      readonly "timeout-minutes"?: unknown;
      readonly env?: Record<string, unknown>;
      readonly strategy?: unknown;
      readonly steps?: readonly {
        readonly id?: string;
        readonly name?: string;
        readonly uses?: string;
        readonly run?: string;
        readonly env?: Record<string, unknown>;
      }[];
    }
  >;
};

function assertCleanStep(step: {
  readonly run?: string;
  readonly env?: Record<string, unknown>;
}): void {
  expect(step.env?.MISE_BUN_VERSION).toBeUndefined();
  const run = step.run ?? "";
  expect(run).not.toMatch(/\bMISE_BUN_VERSION\b/);
  const commandLines = run
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("echo "));
  for (const line of commandLines) {
    expect(line).not.toMatch(/\b(git\s+(add|commit|push)|mise\s+(lock|use))\b/);
    expect(line).not.toMatch(/(?:^|\s)>>?\s*[^&]/);
  }
}

describe("Latest Bun check workflow (#337)", () => {
  const raw = readFileSync(join(ROOT, WORKFLOW_PATH), "utf8");
  const parsed = Bun.YAML.parse(raw) as WorkflowDoc;

  test("passes toolchain workflow validation and runs only on schedule and workflow_dispatch", () => {
    const config = readToolchain({
      miseToml: readFileSync(join(ROOT, "mise.toml"), "utf8"),
    });
    expect(config.ok).toBe(true);
    if (!config.ok) return;
    expect(
      checkWorkflowFiles(
        [{ file: WORKFLOW_PATH, content: raw }],
        config.minVersion,
      ),
    ).toEqual([]);

    expect(parsed.name).toBe("Latest Bun check");
    expect(Object.keys(parsed.on ?? {}).toSorted()).toEqual([
      "schedule",
      "workflow_dispatch",
    ]);
    expect(parsed.permissions).toEqual({ contents: "read" });
  });

  test("forbids MISE_BUN_VERSION and tracked-file writes across all steps", () => {
    expect(parsed.env?.MISE_BUN_VERSION).toBeUndefined();
    const jobs = parsed.jobs ?? {};
    expect(Object.keys(jobs)).toEqual(["latest-bun", "latest-bun-test"]);
    for (const job of Object.values(jobs)) {
      expect(typeof job["timeout-minutes"]).toBe("number");
      expect(job.env?.MISE_BUN_VERSION).toBeUndefined();
      for (const step of job.steps ?? []) assertCleanStep(step);
    }
  });

  test.each([
    ["latest-bun", "latest-check", "run check:static"],
    ["latest-bun-test", "latest-test", "x turbo run build test --force"],
  ])(
    "job %s runs one mise exec bun@latest step, %s, with a D17 repair",
    (jobName, stepId, runs) => {
      const latestSteps = (parsed.jobs?.[jobName]?.steps ?? []).filter((step) =>
        (step.run ?? "").includes("mise exec bun@latest"),
      );
      expect(latestSteps.map(({ id }) => id)).toEqual([stepId]);
      const latestRun = latestSteps[0]?.run ?? "";
      expect(latestRun).toContain(
        `if ! mise exec bun@latest -- bun --no-env-file ${runs}`,
      );
      expect(latestRun).toContain("bun --no-env-file --version");
      expect(latestRun).toContain("D17:");
      expect(latestRun).toContain(`at step ${stepId}. Repair:`);
      expect(latestRun).toContain("exit 1");
    },
  );

  test("the tests run every shard of the whole suite with the kernel repository beside the template", () => {
    const job = parsed.jobs?.["latest-bun-test"];
    expect(job?.strategy).toEqual({
      "fail-fast": false,
      matrix: { shard: [1, 2, 3] },
    });
    const steps = job?.steps ?? [];
    const placed = steps.findIndex(
      ({ uses }) => uses === "./.github/actions/kernel-sibling",
    );
    const tests = steps.findIndex(({ id }) => id === "latest-test");
    expect(placed).toBeGreaterThan(-1);
    expect(tests).toBeGreaterThan(placed);
    const shard = "--shard=${{ matrix.shard }}/3";
    const args = `${shard} --timings=tests/test-timings.json`;
    expect(steps[tests]).toEqual({
      id: "latest-test",
      name: "Run the tests under latest Bun",
      run: `latest_bun=$(mise exec bun@latest -- bun --no-env-file --version)
echo "Latest Bun: \${latest_bun}"
if ! mise exec bun@latest -- bun --no-env-file x turbo run build test --force --output-logs=errors-only -- ${args}; then
  echo "D17: Latest Bun tests failed under Bun \${latest_bun} at step latest-test. Repair: run mise exec bun@\${latest_bun} -- bun run test ${args} locally and fix the incompatibility before moving the Bun pin." >&2
  exit 1
fi
`,
    });
  });

  test("is not a required status check in repository-settings.json", () => {
    const repoSettings = JSON.parse(
      readFileSync(join(ROOT, "repository-settings.json"), "utf8"),
    ) as {
      readonly rulesets?: readonly {
        readonly rules?: readonly {
          readonly parameters?: {
            readonly required_status_checks?: readonly {
              readonly context?: string;
            }[];
          };
        }[];
      }[];
    };
    const requiredContexts = (repoSettings.rulesets ?? []).flatMap((ruleset) =>
      (ruleset.rules ?? []).flatMap((rule) =>
        (rule.parameters?.required_status_checks ?? []).map(
          (check) => check.context,
        ),
      ),
    );
    for (const jobName of Object.keys(parsed.jobs ?? {}))
      expect(
        requiredContexts.filter((context) => context?.startsWith(jobName)),
      ).toEqual([]);
    expect(requiredContexts).not.toContain("Latest Bun check");
  });
});
