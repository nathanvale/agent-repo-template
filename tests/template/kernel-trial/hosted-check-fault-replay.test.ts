import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  commit,
  git,
  gitEnv,
  gitOutput,
  inherited,
} from "../../support/git-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  type Job,
  jobOf,
  sibling,
  type Step,
  workflowOf,
} from "../../support/hosted-check-fixture.ts";
import {
  createPlantedFaultFixture,
  expectNoLeftovers,
  guarded,
  refusalTest,
  tests,
  verdicts,
} from "../../support/planted-fault-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const plantedFixture = createPlantedFaultFixture();

const replayRun = (step: Step) =>
  step.run?.includes("bun run fault-replay") === true;

function replayIndexOf(job: Job): number {
  const index = job.steps.findIndex(replayRun);
  if (index < 0)
    throw new Error(
      "ci.yml fault-replay has no step that runs bun run fault-replay. Repair: restore the replay step in .github/workflows/ci.yml.",
    );
  return index;
}

const faultResultStore = "${{ runner.temp }}/fault-result-store";
const faultResultsKey =
  "fault-results-${{ github.run_id }}-${{ github.run_attempt }}";

const notPassed =
  "!endsWith(steps.earlier.outputs.cache-matched-key, '-success')";
const unlessPassed = `\${{ ${notPassed} }}`;
const results = "${{ steps.commit.outputs.results }}";
const resultFolder = "${{ runner.temp }}/fault-replay-result";

describe("the hosted check", () => {
  test("the fault replay job runs on pull requests with read-only permissions, full history, frozen install, KERNEL_REPOSITORY, BASE_REF from github.base_ref, and merge-base selection", () => {
    const job = jobOf("ci.yml", "fault-replay");
    const checkout = job.steps.find(
      ({ uses }) => uses === "actions/checkout@v4",
    );
    const setupBunIndex = job.steps.findIndex(
      ({ uses }) => uses === "jdx/mise-action@v5",
    );
    const installIndex = job.steps.findIndex(
      ({ run }) => run === "bun install --frozen-lockfile",
    );
    const replayIndex = replayIndexOf(job);
    const replayStep = job.steps[replayIndex];
    expect([
      job.name,
      job.if,
      job.permissions,
      job["runs-on"],
      job["timeout-minutes"],
      job.env,
      checkout?.with,
      setupBunIndex >= 0 &&
        installIndex > setupBunIndex &&
        replayIndex > installIndex,
      replayStep,
    ]).toEqual([
      undefined,
      "github.event_name == 'pull_request'",
      { contents: "read" },
      "ubuntu-latest",
      60,
      { KERNEL_REPOSITORY: "${{ github.workspace }}/../agent-cli-kernel" },
      { "fetch-depth": 0 },
      true,
      {
        env: {
          BASE_REF: "${{ github.base_ref }}",
          FAULT_RESULT_STORE: faultResultStore,
        },
        run: 'base="$(git merge-base "origin/$BASE_REF" HEAD)"\nbun run fault-replay --changed-since "$base"\n',
      },
    ]);
  });

  test(
    "the fault replay step selects only the pull request's own changes when the base branch moved after the merge commit was built",
    async () => {
      const job = jobOf("ci.yml", "fault-replay");
      const replayStep = job.steps[replayIndexOf(job)];
      if (replayStep?.run === undefined)
        throw new Error("ci.yml fault-replay has no run step.");
      const { root } = await plantedFixture.repositoryWithFault({});
      const base = git(root, "rev-parse", "HEAD");
      gitOutput(root, "checkout", "--quiet", "-b", "feature", base);
      commit(root, "notes on pull request", { "README.md": "notes\n" });
      gitOutput(root, "checkout", "--quiet", "main");
      gitOutput(
        root,
        "merge",
        "--quiet",
        "--no-ff",
        "-m",
        "pull request merge commit",
        "feature",
      );
      const mergeCommit = git(root, "rev-parse", "HEAD");
      gitOutput(root, "checkout", "--quiet", "-b", "moved-main", base);
      commit(root, "reword refusal on base branch", {
        "src/limit.ts": guarded.replace("must be", "has to be"),
        "tests/limit.test.ts": tests(
          refusalTest.replace("must be", "has to be"),
        ),
      });
      const movedBase = git(root, "rev-parse", "HEAD");
      gitOutput(root, "update-ref", "refs/remotes/origin/main", movedBase);
      gitOutput(root, "checkout", "--quiet", "--detach", mergeCommit);

      const temporary = plantedFixture.folder("fault-replay-step-tmp-");
      const currentPath = process.env.PATH ?? "";
      const run = await spawnBounded(["bash", "-e", "-c", replayStep.run], {
        cwd: root,
        env: {
          ...inherited(),
          ...gitEnv,
          BASE_REF: "main",
          TMPDIR: temporary,
          PATH: `${dirname(process.execPath)}:${currentPath}`,
        },
        boundMilliseconds: 15_000,
        processGroup: true,
      });
      const lines = run.stdout.split("\n");
      expect(run.exit).toBe(0);
      expect(verdicts(lines)).toEqual([]);
      expect(lines).toContain(
        `No planted fault patches a file changed since ${base.slice(0, 7)}, so there is nothing to replay.`,
      );
      expectNoLeftovers(root, temporary);
    },
    processWatchdog(2),
  );

  test("the fault replay job restores the Fault result store before the replay and saves it after, even when the replay fails, from the folder the replay writes", () => {
    const job = jobOf("ci.yml", "fault-replay");
    const replayIndex = replayIndexOf(job);
    const restoreIndex = job.steps.findIndex(
      ({ uses }) => uses === "actions/cache/restore@v4",
    );
    const saveIndex = job.steps.findIndex(
      ({ uses }) => uses === "actions/cache/save@v4",
    );
    expect([
      job.steps[replayIndex]?.env?.FAULT_RESULT_STORE,
      job.steps[restoreIndex],
      job.steps[saveIndex],
      restoreIndex >= 0 && restoreIndex < replayIndex,
      saveIndex > replayIndex && saveIndex === job.steps.length - 1,
    ]).toEqual([
      faultResultStore,
      {
        name: "Restore the Fault result store",
        uses: "actions/cache/restore@v4",
        with: {
          path: faultResultStore,
          key: faultResultsKey,
          "restore-keys": "fault-results-",
        },
      },
      {
        name: "Save the Fault result store, even when the replay fails",
        if: "${{ !cancelled() }}",
        uses: "actions/cache/save@v4",
        with: { path: faultResultStore, key: faultResultsKey },
      },
      true,
      true,
    ]);
  });

  test("the test job still saves the Turborepo task cache from main only", () => {
    const save = jobOf("ci.yml", "test").steps.filter(
      ({ uses, with: inputs }) =>
        uses?.startsWith("actions/cache/save") &&
        inputs?.path === ".turbo/cache",
    );
    expect(save).toEqual([
      {
        name: "Save the Turborepo task cache from main only",
        if: "github.ref == 'refs/heads/main' && github.event_name != 'pull_request' && steps.passed.outputs.passed != 'true'",
        uses: "actions/cache/save@v4",
        with: {
          path: ".turbo/cache",
          key: "hosted-${{ runner.os }}-${{ hashFiles('bun.lock') }}-shard-${{ matrix.shard }}-${{ github.run_id }}",
        },
      },
    ]);
  });

  test("the fault replay nightly workflow runs once a day and on demand on main with read-only permissions, full history, KERNEL_REPOSITORY, a ninety-minute bound, and a fresh full replay that reads no Fault result store and is skipped only on a night whose commit's newest result that week is a pass", () => {
    const workflow = workflowOf("fault-replay-nightly.yml");
    const first = jobOf("fault-replay-nightly.yml", "earlier-result");
    const shard = jobOf("fault-replay-nightly.yml", "fault-replay-shard");
    const last = jobOf("fault-replay-nightly.yml", "fault-replay-nightly");
    const shards = shard.strategy?.matrix.shard ?? [];
    expect([
      workflow.name,
      workflow.on,
      workflow.permissions,
      Object.keys(workflow.jobs),
      Object.values(workflow.jobs).map(({ permissions }) => permissions),
      first.if,
      first["timeout-minutes"],
      first.outputs,
    ]).toEqual([
      "Fault replay nightly",
      {
        schedule: [{ cron: "37 15 * * *" }],
        workflow_dispatch: null,
      },
      { contents: "read" },
      ["earlier-result", "fault-replay-shard", "fault-replay-nightly"],
      [undefined, undefined, undefined],
      "github.ref == 'refs/heads/main'",
      10,
      {
        attempt: "${{ github.run_attempt }}",
        commit: "${{ steps.commit.outputs.commit }}",
        results,
        passed:
          "${{ endsWith(steps.earlier.outputs.cache-matched-key, '-success') }}",
      },
    ]);
    expect([
      shard.needs,
      shard.if,
      shard["runs-on"],
      shard["timeout-minutes"],
      shard.env,
      shard.strategy,
    ]).toEqual([
      "earlier-result",
      "needs.earlier-result.outputs.passed != 'true'",
      "ubuntu-latest",
      90,
      { KERNEL_REPOSITORY: "${{ github.workspace }}/../agent-cli-kernel" },
      {
        "fail-fast": false,
        matrix: { shard: shards.map((_, index) => index + 1) },
      },
    ]);
    expect(shards.length).toBeGreaterThan(1);
    expect([first, shard, last].map((job) => Object.keys(job))).toEqual([
      ["if", "runs-on", "timeout-minutes", "outputs", "steps"],
      ["needs", "if", "runs-on", "timeout-minutes", "strategy", "env", "steps"],
      ["needs", "if", "runs-on", "timeout-minutes", "steps"],
    ]);
    expect([first["runs-on"], last["runs-on"]]).toEqual([
      "ubuntu-latest",
      "ubuntu-latest",
    ]);
    expect(first.steps).toEqual([
      { uses: "actions/checkout@v4", with: { "fetch-depth": 0 } },
      {
        name: "Name the commit and the week this replay proves",
        id: "commit",
        run: 'mkdir -p "$RUNNER_TEMP/fault-replay-result"\ngit rev-parse HEAD > "$RUNNER_TEMP/fault-replay-result/commit"\necho "commit=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"\necho "results=fault-replay-result-$(date -u +%G-%V)-$(git rev-parse HEAD)-" >> "$GITHUB_OUTPUT"\n',
      },
      {
        name: "Look for the newest result on this commit this week",
        id: "earlier",
        if: "github.event_name == 'schedule' && github.run_attempt == 1",
        uses: "actions/cache/restore@v4",
        with: {
          path: resultFolder,
          key: `${results}\${{ github.run_id }}`,
          "restore-keys": results,
          "lookup-only": true,
        },
      },
      {
        name: "Record that this replay started, so one that ends with no verdict withdraws an earlier pass",
        if: unlessPassed,
        uses: "actions/cache/save@v4",
        with: {
          path: resultFolder,
          key: `${results}\${{ github.run_id }}-\${{ github.run_attempt }}-started`,
        },
      },
    ]);
    expect(shard.steps).toEqual([
      { uses: "actions/checkout@v4", with: { "fetch-depth": 0 } },
      {
        id: "mise-install",
        uses: "jdx/mise-action@v5",
        with: { version: "2026.12.4", cache: false },
      },
      {
        name: "Report mise lock mismatch (D15)",
        if: "failure() && steps.mise-install.outcome == 'failure'",
        run: 'echo "D15: mise setup failed. Check the mise-install step output above; if mise.lock is out of date, run: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2\nexit 1\n',
      },
      { run: "bun install --frozen-lockfile" },
      { uses: sibling },
      {
        run: `bun run fault-replay --fresh --shard \${{ matrix.shard }}/${shards.length}`,
      },
    ]);
    expect([last.needs, last.if, last["timeout-minutes"]]).toEqual([
      ["earlier-result", "fault-replay-shard"],
      "always() && needs.earlier-result.outputs.results != '' && needs.earlier-result.outputs.passed != 'true'",
      10,
    ]);
    expect(last.steps).toEqual([
      {
        name: "Pass only when every shard passed in this attempt",
        env: {
          COMMIT: "${{ needs.earlier-result.outputs.commit }}",
          SHARDS: "${{ needs.fault-replay-shard.result }}",
          STARTED_ATTEMPT: "${{ needs.earlier-result.outputs.attempt }}",
        },
        run: last.steps[0]?.run ?? "",
      },
      {
        name: "Record this replay's result, so a later failure withdraws an earlier pass",
        if: "always()",
        uses: "actions/cache/save@v4",
        with: {
          path: resultFolder,
          key: "${{ needs.earlier-result.outputs.results }}${{ github.run_id }}-${{ github.run_attempt }}-${{ job.status }}",
        },
      },
    ]);
  });

  test.each([
    ["success", "1", 0, ""],
    ["failure", "1", 1, "the shards ended as 'failure'"],
    ["cancelled", "1", 1, "the shards ended as 'cancelled'"],
    ["skipped", "1", 1, "the shards ended as 'skipped'"],
    ["success", "2", 1, "only some jobs were rerun"],
  ])(
    "the fault replay nightly verdict, with shards %s and run attempt %s, exits %i",
    async (shards, attempt, exit, cause) => {
      const last = jobOf("fault-replay-nightly.yml", "fault-replay-nightly");
      const [verdict] = last.steps;
      const temporary = folder("nightly-verdict-");
      const run = await spawnBounded(
        ["bash", "-e", "-c", verdict?.run ?? "exit 99"],
        {
          cwd: temporary,
          env: {
            ...inherited(),
            RUNNER_TEMP: temporary,
            GITHUB_RUN_ATTEMPT: attempt,
            COMMIT: "abc123",
            SHARDS: shards,
            STARTED_ATTEMPT: "1",
          },
          boundMilliseconds: 15_000,
          processGroup: true,
        },
      );
      expect(run.exit).toBe(exit);
      expect(run.stdout).toContain(cause);
      if (exit !== 0) expect(run.stdout).toContain("Repair: ");
      expect(
        readFileSync(join(temporary, "fault-replay-result/commit"), "utf8"),
      ).toBe("abc123\n");
    },
  );
});
