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
    const jobs = Object.entries(parsed.jobs ?? {});
    expect(jobs.length).toBe(1);
    const [, job] = jobs[0] ?? ["", {}];
    expect(typeof job["timeout-minutes"]).toBe("number");
    expect(job.env?.MISE_BUN_VERSION).toBeUndefined();

    for (const step of job.steps ?? []) assertCleanStep(step);
  });

  test("runs one mise exec bun@latest check step with D17 repair", () => {
    const [, job] = Object.entries(parsed.jobs ?? {})[0] ?? ["", {}];
    const latestSteps = (job.steps ?? []).filter((step) =>
      (step.run ?? "").includes(
        "mise exec bun@latest -- bun --no-env-file run check",
      ),
    );
    expect(latestSteps.length).toBe(1);
    const latestRun = latestSteps[0]?.run ?? "";
    expect(latestRun).toContain("bun --no-env-file --version");
    expect(latestRun).toContain("D17:");
    expect(latestRun).toContain("latest-check");
    expect(latestRun).toContain("Repair:");
  });

  test("is not a required status check in repository-settings.json", () => {
    const [jobName] = Object.entries(parsed.jobs ?? {})[0] ?? [""];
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
    expect(requiredContexts).not.toContain(jobName);
    expect(requiredContexts).not.toContain("Latest Bun check");
  });
});
