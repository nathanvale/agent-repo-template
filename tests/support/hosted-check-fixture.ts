import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./bootstrap-cli-fixture.ts";

export const sibling = "./.github/actions/kernel-sibling";

export type Step = {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, unknown>;
};

export type Job = {
  readonly name?: string;
  readonly if?: string;
  readonly needs?: string | readonly string[];
  readonly outputs?: Record<string, string>;
  readonly permissions?: Record<string, string>;
  readonly "runs-on"?: string;
  readonly strategy?: {
    readonly "fail-fast"?: boolean;
    readonly matrix: { readonly shard: readonly number[] };
  };
  readonly "timeout-minutes"?: number;
  readonly env?: Record<string, string>;
  readonly steps: readonly Step[];
};

export type Workflow = {
  readonly name: string;
  readonly on: Record<string, unknown>;
  readonly concurrency?: {
    readonly group?: string;
    readonly "cancel-in-progress"?: boolean | string;
  };
  readonly permissions?: Record<string, string>;
  readonly jobs: Record<string, Job>;
  readonly runs?: { readonly steps: readonly Step[] };
};

export const workflows = join(ROOT, ".github/workflows");

export function workflowAt(path: string): Workflow {
  return Bun.YAML.parse(readFileSync(path, "utf8")) as Workflow;
}

export function workflowOf(workflow: string): Workflow {
  return workflowAt(join(workflows, workflow));
}

export function jobOf(workflow: string, job: string): Job {
  const found = workflowOf(workflow).jobs[job];
  if (found === undefined) throw new Error(`${workflow} has no job ${job}.`);
  return found;
}

export function order(steps: readonly Step[], runs: string) {
  return {
    checkout: steps.findIndex(({ uses }) =>
      uses?.startsWith("actions/checkout"),
    ),
    sibling: steps.findIndex(({ uses }) => uses === sibling),
    tests: steps.findIndex(({ run }) => run?.includes(runs)),
  };
}
