import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { kernelPinFile, readKernelPin } from "../../../src/pin/pin.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git, gitEnv, inherited } from "../../support/git-fixture.ts";
import {
  jobOf,
  order,
  type Step,
  workflowAt,
  workflowOf,
  workflows,
} from "../../support/hosted-check-fixture.ts";
import {
  absentCommit,
  commitOn,
  kernelClone,
  moveBranch,
  trialBase,
} from "../../support/kernel-sibling.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const generatedWorkflows = [
  "generated-repository/hosted-check/ci.yml",
  "generated-repository/copilot-setup/copilot-setup-steps.yml",
] as const;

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
      "in-process-functions",
      "fault-replay",
      "upgrade-gate",
    ]);
    expect(Object.values(workflow.jobs).map(({ name }) => name)).toEqual([
      undefined,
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
        PR_BASE: "origin/${{ github.base_ref }}",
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
          PR_BASE: "HEAD",
          PATH: `${dirname(process.execPath)}:${currentPath}`,
        },
        boundMilliseconds: 15_000,
        processGroup: true,
      });

    const ticketed = [
      "Closes #299.",
      "## Acceptance criteria\n\n> Squash messages pass the rules.",
      "## Summary\n\nChecks the message.",
      "## Evidence\n\n- **Before:** unchecked\n  **After:** checked",
      "## Decisions in this change\n\nNone.",
      "## Merge Danger\n\n**Door:** two-way\n\n**Blast Radius:** tests\n",
    ].join("\n\n");
    const good = await runStepWith(
      "feat: govern squash commit messages",
      `${ticketed}Allows \`—\` inside backticks.`,
    );
    expect(good.exit).toBe(0);

    const shellChars = await runStepWith(
      "feat: keep $(exit 99) and `id` out of shell",
      ticketed,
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
      group:
        "${{ github.workflow }}-${{ github.repository }}-${{ github.event.pull_request.number || github.run_id }}",
      "cancel-in-progress": "${{ github.event.action != 'edited' }}",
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
    expect(jobOf("macos-nightly.yml", "test").if).toBeUndefined();
    expect(Object.hasOwn(faultReplay.on, "schedule")).toBe(true);
    expect(jobOf("fault-replay-nightly.yml", "fault-replay-nightly").if).toBe(
      "github.ref == 'refs/heads/main'",
    );
    expect(Object.hasOwn(hosted.on, "schedule")).toBe(true);
    expect(jobOf("ci.yml", "check").if).toBeUndefined();
    expect(jobOf("ci.yml", "test").if).toBeUndefined();
  });

  test("the macOS nightly runs the static checks and every shard of the whole suite, uncached", () => {
    const { shard } = jobOf("macos-nightly.yml", "test").strategy?.matrix ?? {
      shard: [],
    };
    const count = shard.length;
    expect(count).toBeGreaterThan(1);
    expect(shard).toEqual(Array.from({ length: count }, (_, i) => i + 1));
    expect(jobOf("macos-nightly.yml", "test").steps.at(-1)?.run).toBe(
      `bunx turbo run build test --force --output-logs=errors-only -- --shard=\${{ matrix.shard }}/${count} --timings=tests/test-timings.json --parallel=1 --timeout=20000`,
    );
    expect(jobOf("macos-nightly.yml", "check").steps.at(-1)?.run).toBe(
      "bun run check:static",
    );
    for (const name of ["check", "test"]) {
      const job = jobOf("macos-nightly.yml", name);
      expect(Object.keys(job)).not.toContain("continue-on-error");
      expect(Object.keys(job.steps.at(-1) ?? {})).toEqual(["run"]);
    }
  });

  test.each([
    ["ci.yml", "test", "turbo run build test"],
    ["ci.yml", "fault-replay", "bun run fault-replay"],
    ["ci.yml", "upgrade-gate", "bun run upgrade-gate"],
    ["macos-nightly.yml", "check", "bun run check:static"],
    ["macos-nightly.yml", "test", "turbo run build test"],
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

  test("the upgrade gate job runs on pull requests on ubuntu-latest with full history, pinned Bun, frozen install, KERNEL_REPOSITORY, and a ten-minute bound", () => {
    const job = jobOf("ci.yml", "upgrade-gate");
    const checkout = job.steps.find(
      ({ uses }) => uses === "actions/checkout@v4",
    );
    const setupBunIndex = job.steps.findIndex(
      ({ uses }) => uses === "jdx/mise-action@v5",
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
      { version: "2026.12.4", cache: false },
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
      job.steps.find(({ uses }) => uses?.startsWith("jdx/mise-action"))?.with,
    ]).toEqual([10, { version: "2026.12.4", cache: false }]);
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
