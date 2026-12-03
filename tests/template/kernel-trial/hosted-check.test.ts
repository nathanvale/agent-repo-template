import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { kernelPinFile, readKernelPin } from "../../../src/kernel-pin.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commit,
  git,
  gitEnv,
  gitOutput,
  inherited,
} from "../../support/git-fixture.ts";
import {
  absentCommit,
  commitOn,
  kernelClone,
  moveBranch,
  trialBase,
} from "../../support/kernel-sibling.ts";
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
const sibling = "./.github/actions/kernel-sibling";

type Step = {
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly env?: Record<string, string>;
  readonly with?: Record<string, unknown>;
};
type Job = {
  readonly name?: string;
  readonly if?: string;
  readonly permissions?: Record<string, string>;
  readonly "runs-on"?: string;
  readonly strategy?: {
    readonly matrix: { readonly shard: readonly number[] };
  };
  readonly "timeout-minutes"?: number;
  readonly env?: Record<string, string>;
  readonly steps: readonly Step[];
};

type Workflow = {
  readonly name: string;
  readonly on: Record<string, unknown>;
  readonly concurrency?: {
    readonly group?: string;
    readonly "cancel-in-progress"?: boolean;
  };
  readonly permissions?: Record<string, string>;
  readonly jobs: Record<string, Job>;
};

const workflows = join(ROOT, ".github/workflows");
const generatedWorkflows = [
  "generated-repository/hosted-check/ci.yml",
  "generated-repository/copilot-setup/copilot-setup-steps.yml",
] as const;

function workflowAt(path: string): Workflow {
  return Bun.YAML.parse(readFileSync(path, "utf8")) as Workflow;
}

function workflowOf(workflow: string): Workflow {
  return workflowAt(join(workflows, workflow));
}

function jobOf(workflow: string, job: string): Job {
  const found = workflowOf(workflow).jobs[job];
  if (found === undefined) throw new Error(`${workflow} has no job ${job}.`);
  return found;
}

function order(steps: readonly Step[], runs: string) {
  return {
    checkout: steps.findIndex(({ uses }) =>
      uses?.startsWith("actions/checkout"),
    ),
    sibling: steps.findIndex(({ uses }) => uses === sibling),
    tests: steps.findIndex(({ run }) => run?.includes(runs)),
  };
}

function actionScript(): string {
  const action = Bun.YAML.parse(
    readFileSync(
      join(ROOT, ".github/actions/kernel-sibling/action.yml"),
      "utf8",
    ),
  ) as { runs: { steps: readonly Step[] } };
  const [step] = action.runs.steps;
  if (step?.run === undefined) throw new Error("The action runs no script.");
  return step.run;
}

describe("the hosted check", () => {
  test("the workflow is named Hosted check and keeps reporting every required job context", () => {
    const workflow = workflowOf("ci.yml");
    expect(workflow.name).toBe("Hosted check");
    expect(Object.keys(workflow.jobs)).toEqual([
      "check",
      "test",
      "fault-replay",
      "upgrade-gate",
    ]);
    expect(Object.values(workflow.jobs).map(({ name }) => name)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(jobOf("ci.yml", "test").strategy?.matrix.shard).toEqual([1, 2, 3]);
  });

  test("the check job validates the pull request title and body via environment variables without shell interpolation", async () => {
    const step = jobOf("ci.yml", "check").steps.find(
      ({ name }) => name === "Pull request message",
    );
    expect(step).toEqual({
      name: "Pull request message",
      if: "github.event_name == 'pull_request'",
      env: {
        PR_TITLE: "${{ github.event.pull_request.title }}",
        PR_BODY: "${{ github.event.pull_request.body }}",
      },
      run: "bun src/cli.ts commits message --from-env",
    });
    if (step?.run === undefined)
      throw new Error("ci.yml check job has no Pull request message step.");

    const currentPath = process.env.PATH ?? "";
    const runStepWith = async (title: string, body = "") =>
      await spawnBounded(["bash", "-e", "-c", step.run ?? ""], {
        cwd: ROOT,
        env: {
          ...inherited(),
          PR_TITLE: title,
          PR_BODY: body,
          PATH: `${dirname(process.execPath)}:${currentPath}`,
        },
        boundMilliseconds: 15_000,
        processGroup: true,
      });

    const good = await runStepWith(
      "feat: govern squash commit messages",
      "Allows `—` inside backticks.",
    );
    expect(good.exit).toBe(0);

    const shellChars = await runStepWith(
      "feat: keep $(exit 99) and `id` out of shell",
      "",
    );
    expect(shellChars.exit).toBe(0);

    const badDash = await runStepWith("feat: reject em dash \u2014 in title");
    expect(badDash.exit).toBe(3);

    const badType = await runStepWith("Update README without a type");
    expect(badType.exit).toBe(3);

    const badBodyDash = await runStepWith(
      "feat: clean title",
      "Body has an en dash \u2013 outside backticks.",
    );
    expect(badBodyDash.exit).toBe(3);
  });

  test("ci.yml cancels stale pull request runs without cancelling pushes to the default branch", () => {
    expect(workflowOf("ci.yml").concurrency).toEqual({
      group: "${{ github.workflow }}-${{ github.head_ref || github.run_id }}",
      "cancel-in-progress": true,
    });
  });

  test("every job in every hosted workflow sets a positive timeout-minutes bound", () => {
    const files = [
      ...readdirSync(workflows)
        .toSorted()
        .map((workflow) => `.github/workflows/${workflow}`),
      ...generatedWorkflows,
    ];
    const missing = files.flatMap((file) =>
      Object.entries(workflowAt(join(ROOT, file)).jobs).flatMap(
        ([name, job]) => {
          const bound = job["timeout-minutes"];
          return typeof bound === "number" &&
            Number.isInteger(bound) &&
            bound > 0
            ? []
            : [`${file} ${name}`];
        },
      ),
    );
    expect(missing).toEqual([]);
  });

  test("the template's own nightly workflows still run without an opt-in variable", () => {
    const macos = workflowOf("macos-nightly.yml");
    const faultReplay = workflowOf("fault-replay-nightly.yml");
    const hosted = workflowOf("ci.yml");
    expect(Object.hasOwn(macos.on, "schedule")).toBe(true);
    expect(jobOf("macos-nightly.yml", "check").if).toBeUndefined();
    expect(Object.hasOwn(faultReplay.on, "schedule")).toBe(true);
    expect(jobOf("fault-replay-nightly.yml", "fault-replay-nightly").if).toBe(
      "github.ref == 'refs/heads/main'",
    );
    expect(Object.hasOwn(hosted.on, "schedule")).toBe(true);
    expect(jobOf("ci.yml", "check").if).toBeUndefined();
    expect(jobOf("ci.yml", "test").if).toBeUndefined();
  });

  test.each([
    ["ci.yml", "test", "turbo run build test"],
    ["ci.yml", "fault-replay", "bun run fault-replay"],
    ["ci.yml", "upgrade-gate", "bun run upgrade-gate"],
    ["macos-nightly.yml", "check", "bun run check"],
    [
      "fault-replay-nightly.yml",
      "fault-replay-nightly",
      "bun run fault-replay",
    ],
    ["pin-verification.yml", "pin-verification", "bun run pin:verify"],
  ])(
    "%s job %s places the kernel repository beside the template after its checkout and before its tests",
    (workflow, job, runs) => {
      const {
        checkout,
        sibling: placed,
        tests,
      } = order(jobOf(workflow, job).steps, runs);
      expect([checkout >= 0, checkout < placed, placed < tests]).toEqual([
        true,
        true,
        true,
      ]);
    },
  );

  test("the fault replay job runs on pull requests with read-only permissions, full history, frozen install, KERNEL_REPOSITORY, BASE_REF from github.base_ref, and merge-base selection", () => {
    const job = jobOf("ci.yml", "fault-replay");
    const checkout = job.steps.find(
      ({ uses }) => uses === "actions/checkout@v4",
    );
    const setupBunIndex = job.steps.findIndex(
      ({ uses }) => uses === "oven-sh/setup-bun@v2",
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
      job.steps,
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
      [
        { uses: "actions/checkout@v4", with: { "fetch-depth": 0 } },
        { uses: "oven-sh/setup-bun@v2", with: { "bun-version": "1.4.4" } },
        { run: "bun install --frozen-lockfile" },
        { uses: sibling },
        { run: "bun run fault-replay" },
      ],
    ]);
  });

  test("the upgrade gate job runs on pull requests on ubuntu-latest with full history, pinned Bun, frozen install, KERNEL_REPOSITORY, and a ten-minute bound", () => {
    const job = jobOf("ci.yml", "upgrade-gate");
    const checkout = job.steps.find(
      ({ uses }) => uses === "actions/checkout@v4",
    );
    const setupBunIndex = job.steps.findIndex(
      ({ uses }) => uses === "oven-sh/setup-bun@v2",
    );
    const installIndex = job.steps.findIndex(
      ({ run }) => run === "bun install --frozen-lockfile",
    );
    const gateIndex = job.steps.findIndex(
      ({ run }) => run === "bun run upgrade-gate",
    );
    expect([
      job.if,
      job["runs-on"],
      job["timeout-minutes"],
      job.env,
      checkout?.with,
      job.steps[setupBunIndex]?.with,
      setupBunIndex >= 0 &&
        installIndex > setupBunIndex &&
        gateIndex > installIndex,
    ]).toEqual([
      "github.event_name == 'pull_request'",
      "ubuntu-latest",
      10,
      { KERNEL_REPOSITORY: "${{ github.workspace }}/../agent-cli-kernel" },
      { "fetch-depth": 0 },
      { "bun-version": "1.4.4" },
      true,
    ]);
  });

  test("the pin verification workflow runs on every pull request, on every push to main, by hand, and once a week", () => {
    expect(workflowOf("pin-verification.yml").on).toEqual({
      pull_request: null,
      push: { branches: ["main"] },
      schedule: [{ cron: "23 16 * * 0" }],
      workflow_dispatch: null,
    });
  });

  test("the pin verification job stops within ten minutes, and sets up Bun with no cache", () => {
    const job = jobOf("pin-verification.yml", "pin-verification");
    expect([
      job["timeout-minutes"],
      job.steps.find(({ uses }) => uses?.startsWith("oven-sh/setup-bun"))?.with,
    ]).toEqual([10, { "bun-version": "1.4.4", "no-cache": true }]);
  });

  test("no workflow filters its pull requests or pushes by path, because a required check that a path filter skips never reports and blocks merging", () => {
    const filtered = readdirSync(workflows).flatMap((workflow) =>
      ["pull_request", "push"].flatMap((event) => {
        const trigger = Object(workflowOf(workflow).on[event]) as object;
        return ["paths", "paths-ignore"]
          .filter((filter) => Object.hasOwn(trigger, filter))
          .map((filter) => `${workflow} ${event} ${filter}`);
      }),
    );
    expect(filtered).toEqual([]);
  });

  test(
    "its step fails, and so does its job, when the kernel pin names a commit the remote does not hold",
    async () => {
      const work = folder("hosted-check-");
      const remote = kernelClone(join(work, "remote"), trialBase);
      const template = join(work, "runner/template");
      mkdirSync(template, { recursive: true });
      writeFileSync(
        join(template, kernelPinFile),
        JSON.stringify({
          ...readKernelPin(ROOT),
          remote,
          commit: absentCommit,
        }),
      );
      const run = await spawnBounded(["bash", "-e", "-c", actionScript()], {
        cwd: template,
        env: { ...inherited(), ...gitEnv },
        processGroup: true,
      });
      expect(run.exit).not.toBe(0);
      expect(run.stderr).toContain(absentCommit);
    },
    processWatchdog(1),
  );

  test(
    "its step clones the remote the kernel pin names, with its history, into the folder beside the template, at the pinned commit",
    async () => {
      const work = folder("hosted-check-");
      const remote = kernelClone(join(work, "remote"), trialBase);
      moveBranch(
        remote,
        "main",
        commitOn(remote, [trialBase], "a commit after the pinned one"),
      );
      const template = join(work, "runner/template");
      mkdirSync(template, { recursive: true });
      writeFileSync(
        join(template, kernelPinFile),
        JSON.stringify({ ...readKernelPin(ROOT), remote, commit: trialBase }),
      );
      const run = await spawnBounded(["bash", "-e", "-c", actionScript()], {
        cwd: template,
        env: { ...inherited(), ...gitEnv },
        processGroup: true,
      });
      expect(run).toMatchObject({ exit: 0, stderr: "" });
      const placed = join(work, "runner", readKernelPin(ROOT).repository);
      expect([
        git(placed, "rev-parse", "HEAD"),
        git(placed, "rev-list", "--count", "HEAD") === "1",
      ]).toEqual([trialBase, false]);
    },
    processWatchdog(1),
  );
});
