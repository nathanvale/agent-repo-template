import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import {
  jobOf,
  type Step,
  workflowAt,
} from "../../support/hosted-check-fixture.ts";
import { spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const ACTION = "./.github/actions/passed-commits";
const NOT_PASSED = "steps.passed.outputs.passed != 'true'";

function actionSteps(): readonly Step[] {
  return workflowAt(join(ROOT, ACTION, "action.yml")).runs?.steps ?? [];
}

function namingScript(steps: readonly Step[]): string {
  const step = steps.find(({ id }) => id === "commits");
  if (step?.run === undefined) throw new Error("No step names the commits.");
  return step.run;
}

const generatedSteps = [
  "generated-repository/hosted-check/ci.yml",
  "generated-repository/overlay/.github/workflows/hosted-check.yml",
].map((file) => workflowAt(join(ROOT, file)).jobs.check?.steps ?? []);

async function keyOf(
  script: string,
  repository: string,
  eventName: string,
): Promise<string> {
  const runner = folder("passed-commits-runner-");
  const output = join(runner, "output");
  writeFileSync(
    join(runner, "date"),
    '#!/bin/sh\n[ "$*" = "-u +%G-%V" ] && echo 2026-52 || echo not-the-iso-week\n',
    { mode: 0o755 },
  );
  writeFileSync(output, "");
  const run = await spawnBounded(["bash", "-e", "-c", script], {
    cwd: repository,
    env: {
      ...inherited(),
      ...gitEnv,
      BASE_REF: "main",
      EVENT_NAME: eventName,
      GITHUB_OUTPUT: output,
      JOB: "check",
      PATH: `${runner}:${process.env.PATH ?? ""}`,
      RUNNER_TEMP: runner,
    },
    processGroup: true,
  });
  expect(run).toMatchObject({ exit: 0, stderr: "" });
  const key = /^key=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1];
  if (key === undefined) throw new Error("The step wrote no key.");
  return key;
}

function mergedPullRequest() {
  const repository = folder("passed-commits-");
  mkdirSync(repository, { recursive: true });
  initRepository(repository);
  const root = commitIn(repository, "root", { "a.txt": "a\n" }).sha;
  const head = commitIn(repository, "head", { "b.txt": "b\n" }).sha;
  const mergeOnto = (file: string) => {
    git(repository, "checkout", "--quiet", "--detach", root);
    const base = commitIn(repository, file, { [file]: "base\n" }).sha;
    git(repository, "merge", "--quiet", "--no-ff", "-m", "merge", head);
    return base;
  };
  return { repository, head, mergeOnto };
}

describe("a Hosted check job that already passed on the same commits", () => {
  test("a pull request's key names the ISO week, its base branch, and its base and head commits, so a moved base changes it", async () => {
    const { repository, head, mergeOnto } = mergedPullRequest();
    const scripts = [actionSteps(), ...generatedSteps].map(namingScript);
    for (const file of ["first.txt", "second.txt"]) {
      const base = mergeOnto(file);
      for (const script of scripts)
        expect(await keyOf(script, repository, "pull_request")).toBe(
          `passed-check-2026-52-main-${base}-${head}`,
        );
    }
  });

  test("a run on main has a key that names the commit itself", async () => {
    const { repository, mergeOnto } = mergedPullRequest();
    mergeOnto("first.txt");
    expect(
      await keyOf(namingScript(actionSteps()), repository, "schedule"),
    ).toBe(`passed-check-2026-52-${git(repository, "rev-parse", "HEAD")}`);
  });

  test("only a first attempt on a pull request or the nightly looks for an earlier pass, by its exact key", () => {
    const lookup = actionSteps().find(({ id }) => id === "lookup");
    expect(lookup).toMatchObject({
      if: "github.run_attempt == 1 && (github.event_name == 'pull_request' || github.event_name == 'schedule')",
      with: { key: "${{ steps.commits.outputs.key }}", "lookup-only": true },
    });
    expect(lookup?.with).not.toHaveProperty("restore-keys");
    for (const steps of generatedSteps)
      expect(steps.find(({ id }) => id === "passed")?.with).toEqual({
        path: "${{ runner.temp }}/passed-commits",
        key: "${{ steps.commits.outputs.key }}",
        "lookup-only": true,
      });
  });

  test.each([
    ["test", "test-${{ matrix.shard }}"],
    ["in-process-functions", "in-process-functions"],
    ["upgrade-gate", "upgrade-gate"],
  ])(
    "job %s looks right after its checkout, and records its pass last, only when every step succeeded",
    (job, name) => {
      const { steps } = jobOf("ci.yml", job);
      expect(steps[1]).toEqual({
        id: "passed",
        uses: ACTION,
        with: { job: name },
      });
      expect(steps.at(-1)).toMatchObject({
        if: NOT_PASSED,
        uses: "actions/cache/save@v4",
        with: {
          path: "${{ steps.passed.outputs.path }}",
          key: "${{ steps.passed.outputs.key }}",
        },
      });
    },
  );

  test.each([
    [
      "test",
      ["Report mise lock mismatch (D15)", "Upload shard JUnit test report"],
    ],
    ["in-process-functions", ["Report mise lock mismatch (D15)"]],
    ["upgrade-gate", ["Report mise lock mismatch (D15)"]],
  ])(
    "job %s skips a step only when the lookup found a pass",
    (job, unconditional) => {
      const later = jobOf("ci.yml", job).steps.slice(2);
      const skips = (step: Step) =>
        step.if === NOT_PASSED || step.if?.endsWith(` && ${NOT_PASSED}`);
      expect(
        later.filter((step) => !skips(step)).map(({ name }) => name),
      ).toEqual(unconditional);
      expect(workflowAt(join(ROOT, ACTION, "action.yml"))).toMatchObject({
        outputs: { passed: { value: "${{ steps.lookup.outputs.cache-hit }}" } },
      });
    },
  );

  test("the key's base branch comes from the pull request's base in every workflow", () => {
    for (const steps of [actionSteps(), ...generatedSteps])
      expect(steps.find(({ id }) => id === "commits")?.env).toMatchObject({
        BASE_REF: "${{ github.base_ref }}",
      });
  });

  test("the check and fault-replay jobs never reuse a pass, because the check job reads the title and body", () => {
    for (const job of ["check", "fault-replay"])
      expect(
        jobOf("ci.yml", job).steps.filter(({ uses }) => uses === ACTION),
      ).toEqual([]);
  });
});
