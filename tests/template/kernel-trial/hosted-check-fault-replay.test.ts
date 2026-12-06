import { describe, expect, test } from "bun:test";
import { dirname } from "node:path";
import {
  commit,
  git,
  gitEnv,
  gitOutput,
  inherited,
} from "../../support/git-fixture.ts";
import {
  jobOf,
  sibling,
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

const plantedFixture = createPlantedFaultFixture();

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
    const replayIndex = job.steps.length - 1;
    const replayStep = job.steps.at(-1);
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
      30,
      { KERNEL_REPOSITORY: "${{ github.workspace }}/../agent-cli-kernel" },
      { "fetch-depth": 0 },
      true,
      {
        env: { BASE_REF: "${{ github.base_ref }}" },
        run: 'base="$(git merge-base "origin/$BASE_REF" HEAD)"\nbun run fault-replay --changed-since "$base"\n',
      },
    ]);
  });

  test(
    "the fault replay step selects only the pull request's own changes when the base branch moved after the merge commit was built",
    async () => {
      const replayStep = jobOf("ci.yml", "fault-replay").steps.at(-1);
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

  test("the fault replay nightly workflow runs once a day and on demand on main with read-only permissions, full history, KERNEL_REPOSITORY, a ninety-minute bound, and full replay", () => {
    const workflow = workflowOf("fault-replay-nightly.yml");
    const job = jobOf("fault-replay-nightly.yml", "fault-replay-nightly");
    expect([
      workflow.name,
      workflow.on,
      workflow.permissions,
      Object.keys(workflow.jobs),
      job.if,
      job.permissions,
      job["runs-on"],
      job["timeout-minutes"],
      job.env,
    ]).toEqual([
      "Fault replay nightly",
      {
        schedule: [{ cron: "37 15 * * *" }],
        workflow_dispatch: null,
      },
      { contents: "read" },
      ["fault-replay-nightly"],
      "github.ref == 'refs/heads/main'",
      undefined,
      "ubuntu-latest",
      90,
      { KERNEL_REPOSITORY: "${{ github.workspace }}/../agent-cli-kernel" },
    ]);
    expect(job.steps).toEqual([
      { uses: "actions/checkout@v4", with: { "fetch-depth": 0 } },
      {
        id: "mise-install",
        uses: "jdx/mise-action@v5",
        with: { version: "2026.11.10", cache: false },
      },
      {
        name: "Report mise lock mismatch (D15)",
        if: "failure() && steps.mise-install.outcome == 'failure'",
        run: 'echo "D15: mise install --locked failed. Renovate did not refresh the lock: see open choice 3\'s fallback. Repair: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2\nexit 1\n',
      },
      { run: "bun install --frozen-lockfile" },
      { uses: sibling },
      { run: "bun run fault-replay" },
    ]);
  });
});
