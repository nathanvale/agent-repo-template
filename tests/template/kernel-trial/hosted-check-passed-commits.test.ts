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

async function resultsOf(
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
  const results = /^results=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1];
  if (results === undefined) throw new Error("The step named no results.");
  return results;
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
        expect(await resultsOf(script, repository, "pull_request")).toBe(
          `result-check-2026-52-main-${base}-${head}-`,
        );
    }
  });

  test("a run on main has a key that names the commit itself", async () => {
    const { repository, mergeOnto } = mergedPullRequest();
    mergeOnto("first.txt");
    expect(
      await resultsOf(namingScript(actionSteps()), repository, "schedule"),
    ).toBe(`result-check-2026-52-${git(repository, "rev-parse", "HEAD")}-`);
  });

  test("only a first attempt on a pull request or the nightly looks for an earlier result, and takes the newest one on these exact commits", () => {
    const lookup = {
      uses: "actions/cache/restore@v4",
      with: {
        key: "${{ steps.commits.outputs.results }}${{ github.run_id }}",
        "restore-keys": "${{ steps.commits.outputs.results }}",
        "lookup-only": true,
      },
    };
    expect(actionSteps().find(({ id }) => id === "lookup")).toMatchObject({
      if: "github.run_attempt == 1 && (github.event_name == 'pull_request' || github.event_name == 'schedule')",
      ...lookup,
    });
    for (const steps of generatedSteps)
      expect(steps.find(({ id }) => id === "earlier")).toMatchObject({
        if: "github.event_name == 'pull_request' && github.run_attempt == 1",
        ...lookup,
      });
  });

  test("a later failure withdraws an earlier pass, because every run records its own result and only a newest success counts", () => {
    const heavy = ["test", "in-process-functions", "upgrade-gate"].map(
      (job) => jobOf("ci.yml", job).steps,
    );
    for (const steps of heavy)
      expect(steps.at(-1)).toMatchObject({
        if: "always() && steps.passed.outputs.results != '' && steps.passed.outputs.passed != 'true'",
        uses: "actions/cache/save@v4",
        with: {
          path: "${{ steps.passed.outputs.path }}",
          key: "${{ steps.passed.outputs.results }}${{ github.run_id }}-${{ github.run_attempt }}-${{ job.status }}",
        },
      });
    for (const steps of generatedSteps)
      expect(
        steps.find(({ name }) => name === "Record this run's result"),
      ).toMatchObject({
        if: "always() && steps.commits.outputs.results != '' && !endsWith(steps.earlier.outputs.cache-matched-key, '-success')",
        uses: "actions/cache/save@v4",
        with: {
          path: "${{ runner.temp }}/passed-commits",
          key: "${{ steps.commits.outputs.results }}${{ github.run_id }}-${{ github.run_attempt }}-${{ job.status }}",
        },
      });
    expect(workflowAt(join(ROOT, ACTION, "action.yml"))).toMatchObject({
      outputs: {
        passed: {
          value:
            "${{ endsWith(steps.lookup.outputs.cache-matched-key, '-success') }}",
        },
      },
    });
  });

  test("a run that ends with no verdict still withdraws an earlier pass, because it records that it started before any other work", () => {
    const started = "${{ github.run_id }}-${{ github.run_attempt }}-started";
    expect(actionSteps().map(({ id }) => id)).toEqual([
      "commits",
      "lookup",
      "started",
    ]);
    expect(actionSteps()[2]).toMatchObject({
      if: "${{ !endsWith(steps.lookup.outputs.cache-matched-key, '-success') }}",
      uses: "actions/cache/save@v4",
      with: { key: `\${{ steps.commits.outputs.results }}${started}` },
    });
    for (const steps of generatedSteps) {
      expect(steps.slice(1, 4).map(({ id }) => id)).toEqual([
        "commits",
        "earlier",
        "started",
      ]);
      expect(steps[3]).toMatchObject({
        if: "github.event_name == 'pull_request' && !endsWith(steps.earlier.outputs.cache-matched-key, '-success')",
        uses: "actions/cache/save@v4",
        with: { key: `\${{ steps.commits.outputs.results }}${started}` },
      });
    }
  });

  test.each([
    ["test", "test-${{ matrix.shard }}"],
    ["in-process-functions", "in-process-functions"],
    ["upgrade-gate", "upgrade-gate"],
  ])(
    "job %s looks for an earlier pass right after its checkout",
    (job, name) => {
      const { steps } = jobOf("ci.yml", job);
      expect(steps[1]).toEqual({
        id: "passed",
        uses: ACTION,
        with: { job: name },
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
      const later = jobOf("ci.yml", job).steps.slice(2, -1);
      const skips = (step: Step) =>
        step.if === NOT_PASSED || step.if?.endsWith(` && ${NOT_PASSED}`);
      expect(
        later.filter((step) => !skips(step)).map(({ name }) => name),
      ).toEqual(unconditional);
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
