import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  invoke,
  requireSuccess,
  ROOT,
} from "../../support/bootstrap-cli-fixture.ts";
import { bunSupportFloor } from "../../support/bun-pin.ts";
import { generatedHostedCheckProblems } from "../../support/generated-hosted-check.ts";
import { processWatchdog } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";
import {
  asRecord,
  own,
  parseYamlFile,
} from "../../support/workflow-document.ts";

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
});

const TEMPLATE_WORKFLOW = `name: Hosted check

on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
  push:
    branches: [main]

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - id: mise-install
        uses: jdx/mise-action@v5
        with:
          version: "2026.12.4"
          cache: false
      - name: Report mise lock mismatch (D15)
        if: failure() && steps.mise-install.outcome == 'failure'
        run: |
          echo "D15: mise install --locked failed. Renovate did not refresh the lock: see open choice 3's fallback. Repair: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2
          exit 1
      - uses: actions/cache/restore@v4
      - uses: actions/cache/save@v4
      - uses: actions/upload-artifact@v4
      - run: bun install --frozen-lockfile
      - run: bun run check
`;

const GENERATED_WORKFLOW = `name: Hosted check

on:
  pull_request:
    types: [opened, synchronize, reopened, edited]
  push:
    branches: [main]
  schedule:
    - cron: "30 16 * * *"
  workflow_dispatch:

permissions:
  contents: read

env:
  TURBO_TELEMETRY_DISABLED: "1"

concurrency:
  group: \${{ github.workflow }}-\${{ github.repository }}-\${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

jobs:
  check:
    if: github.event_name != 'schedule' || vars.ENABLE_NIGHTLY == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 15
    permissions:
      actions: read
      contents: read
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: mise-install
        uses: jdx/mise-action@v5
        with:
          version: "2026.12.4"
          cache: false
      - name: Report mise lock mismatch (D15)
        if: failure() && steps.mise-install.outcome == 'failure'
        run: |
          echo "D15: mise install --locked failed. Renovate did not refresh the lock: see open choice 3's fallback. Repair: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2
          exit 1
      - name: Restore the Turborepo task cache
        uses: actions/cache/restore@v4
        with:
          path: .turbo/cache
          key: hosted-\${{ runner.os }}-\${{ hashFiles('bun.lock') }}-\${{ github.run_id }}
          restore-keys: |
            hosted-\${{ runner.os }}-\${{ hashFiles('bun.lock') }}-
      - run: bun install --frozen-lockfile
      - run: bun audit --audit-level=high
      - name: Repository-wide checks
        run: bun run check:static
      - name: Check Fallow recorded hits did not grow
        if: github.event_name != 'schedule'
        env:
          BASE: \${{ github.event.pull_request.base.sha || github.event.before }}
          EVENT_NAME: \${{ github.event_name }}
        run: |
          if [ -z "\${BASE:-}" ] || ! git cat-file -e "\${BASE}^{commit}" 2>/dev/null; then
            if [ "\${EVENT_NAME:-}" != "pull_request" ]; then
              echo "::notice::Skipping Fallow recorded-hits growth check: no earlier commit to compare (\${BASE:-empty})."
              exit 0
            fi
            echo "::error::Fallow recorded-hits growth check cannot run: base commit '\${BASE:-empty}' is missing from this checkout. Check out with fetch-depth: 0, then rerun the job."
            exit 1
          fi
          bun run check:branch
      - name: Build and test what this pull request can affect, or everything uncached on main and nightly
        env:
          TURBO_FLAG: \${{ github.event_name == 'pull_request' && '--affected' || '--force' }}
        run: bunx turbo run build test "$TURBO_FLAG" --output-logs=errors-only
      - name: Upload JUnit test report
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: test-results
          path: .test-results/junit.xml
          include-hidden-files: true
          if-no-files-found: warn
      - name: Check that no changed test file lost tests against main
        if: github.event_name == 'pull_request'
        env:
          GH_TOKEN: \${{ github.token }}
          BASE: \${{ github.event.pull_request.base.sha }}
        run: |
          gh run download "$(gh run list --commit "$BASE" --limit 1 --json databaseId --jq '.[0].databaseId')" --name test-results
          bun run check:test-counts
      - name: Save the Turborepo task cache from main only
        if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
        uses: actions/cache/save@v4
        with:
          path: .turbo/cache
          key: hosted-\${{ runner.os }}-\${{ hashFiles('bun.lock') }}-\${{ github.run_id }}
`;

const STEPS_MESSAGE =
  'recipe .github/workflows/ci.yml job check must run actions/checkout@v4 with fetch-depth: 0, jdx/mise-action@v5, the D15 failure step, bun install --frozen-lockfile, bun audit --audit-level=high, bun run check:static, the branch checks (bun run check:branch) with BASE ${{ github.event.pull_request.base.sha || github.event.before }} and EVENT_NAME ${{ github.event_name }} before build and test so a slow test suite cannot starve them, Turborepo build and test (bunx turbo run build test "$TURBO_FLAG" --output-logs=errors-only), upload the JUnit report (actions/upload-artifact with if: always()), the dropped-tests check (bun run check:test-counts) on pull requests with BASE ${{ github.event.pull_request.base.sha }}, and the cache restore and save from main only (actions/cache/restore, actions/cache/save). Repair: match those steps in order in generated-repository/hosted-check/ci.yml.';

function tree(files: Record<string, string>): string {
  const root = testFolder("generated-hosted-check-");
  folders.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const fixtureTemplate = tree({
  "package.json": `${JSON.stringify(bunSupportFloor("1.4.5"))}\n`,
  ".github/workflows/ci.yml": TEMPLATE_WORKFLOW,
});

function problemsFor(
  generatedFiles: Record<string, string>,
  template = fixtureTemplate,
): Promise<string[]> {
  return generatedHostedCheckProblems(template, tree(generatedFiles), "recipe");
}

test(
  "a repository Bootstrap generates holds a Hosted check workflow pinned to the template's actions and Bun version",
  async () => {
    const destination = join(testFolder("generated-hosted-check-"), "repo");
    folders.push(dirname(destination));
    requireSuccess(
      await invoke(
        "--destination",
        destination,
        "--source-packet",
        "https://example.test/spec",
        "--json",
      ),
      "bootstrap",
    );
    expect(
      await generatedHostedCheckProblems(ROOT, destination, "generated"),
    ).toEqual([]);
    expect(
      readFileSync(join(destination, ".github/workflows/ci.yml"), "utf8"),
    ).toContain("gh variable set ENABLE_NIGHTLY --body true");
  },
  processWatchdog(1),
);

test("a generated tree matching the template's Hosted check workflow and pins has no problem", async () => {
  expect(
    await problemsFor({ ".github/workflows/ci.yml": GENERATED_WORKFLOW }),
  ).toEqual([]);
});

test("a generated tree that lacks the Hosted check workflow fails, naming the workflow and the recipe table", async () => {
  expect(await problemsFor({})).toEqual([
    "recipe has no .github/workflows/ci.yml. Repair: copy generated-repository/hosted-check into .github/workflows in KERNEL_RECIPE in src/shared/recipe.ts.",
  ]);
});

test.each<[string, string, string]>([
  [
    "an actions/checkout pin older than the template's",
    GENERATED_WORKFLOW.replace("actions/checkout@v4", "actions/checkout@v3"),
    "recipe .github/workflows/ci.yml job check step #1 uses actions/checkout@v3, and the template pins actions/checkout@v4. Repair: set uses: actions/checkout@v4 in generated-repository/hosted-check/ci.yml.",
  ],
  [
    "a jdx/mise-action pin older than the template's",
    GENERATED_WORKFLOW.replace("jdx/mise-action@v5", "jdx/mise-action@v4"),
    "recipe .github/workflows/ci.yml job check step #2 uses jdx/mise-action@v4, and the template pins jdx/mise-action@v5. Repair: set uses: jdx/mise-action@v5 in generated-repository/hosted-check/ci.yml.",
  ],
  [
    "a mise version older than the template's",
    GENERATED_WORKFLOW.replace('version: "2026.12.4"', 'version: "2026.11.9"'),
    'recipe .github/workflows/ci.yml job check step #2 sets mise version 2026.11.9, and the template pins 2026.12.4. Repair: set version: "2026.12.4" in generated-repository/hosted-check/ci.yml.',
  ],
  [
    "a mise-action step without version",
    GENERATED_WORKFLOW.replace('          version: "2026.12.4"\n', ""),
    'recipe .github/workflows/ci.yml job check step #2 has no mise version. Repair: set version: "2026.12.4" in generated-repository/hosted-check/ci.yml.',
  ],
  [
    "a mise-action step with cache: true",
    GENERATED_WORKFLOW.replace("cache: false", "cache: true"),
    "recipe .github/workflows/ci.yml job check step #2 must set cache: false. Repair: set cache: false on jdx/mise-action in generated-repository/hosted-check/ci.yml.",
  ],
  [
    "write permissions",
    GENERATED_WORKFLOW.replace("contents: read", "contents: write"),
    "recipe .github/workflows/ci.yml must set read-only permissions (contents: read). Repair: set top-level permissions to contents: read.",
  ],
  [
    "omitted permissions",
    GENERATED_WORKFLOW.replace("permissions:\n  contents: read\n\n", ""),
    "recipe .github/workflows/ci.yml must set read-only permissions (contents: read). Repair: set top-level permissions to contents: read.",
  ],
  [
    "actions: read granted at top level, to every job",
    GENERATED_WORKFLOW.replace(
      "permissions:\n  contents: read\n",
      "permissions:\n  actions: read\n  contents: read\n",
    ),
    "recipe .github/workflows/ci.yml must set read-only permissions (contents: read). Repair: set top-level permissions to contents: read.",
  ],
  [
    "a check job without actions: read for main's test reports",
    GENERATED_WORKFLOW.replace("      actions: read\n", ""),
    "recipe .github/workflows/ci.yml job check must read only contents and Actions runs (actions: read, contents: read), so its dropped-tests step can download main's test reports. Repair: set permissions on jobs.check to actions: read and contents: read, and keep top-level permissions at contents: read.",
  ],
  [
    "a check job that may write to Actions runs",
    GENERATED_WORKFLOW.replace(
      "      actions: read\n",
      "      actions: write\n",
    ),
    "recipe .github/workflows/ci.yml job check must read only contents and Actions runs (actions: read, contents: read), so its dropped-tests step can download main's test reports. Repair: set permissions on jobs.check to actions: read and contents: read, and keep top-level permissions at contents: read.",
  ],
  [
    "a workflow with no dropped-tests check",
    GENERATED_WORKFLOW.replace(
      "          bun run check:test-counts\n",
      "          true\n",
    ),
    STEPS_MESSAGE,
  ],
  [
    "a non-Linux runner",
    GENERATED_WORKFLOW.replace("ubuntu-latest", "macos-latest"),
    "recipe .github/workflows/ci.yml job check runs on macos-latest, not ubuntu-latest. Repair: set runs-on: ubuntu-latest.",
  ],
  [
    "a path filter on pull_request",
    GENERATED_WORKFLOW.replace(
      "    types: [opened, synchronize, reopened, edited]\n",
      "    types: [opened, synchronize, reopened, edited]\n    paths: [src/**]\n",
    ),
    "recipe .github/workflows/ci.yml pull_request trigger must set types: [opened, synchronize, reopened, edited] with no path filter. Repair: set pull_request.types to [opened, synchronize, reopened, edited] with no paths or paths-ignore.",
  ],
  [
    "a pull_request trigger omitting edited",
    GENERATED_WORKFLOW.replace(
      "    types: [opened, synchronize, reopened, edited]\n",
      "    types: [opened, synchronize, reopened]\n",
    ),
    "recipe .github/workflows/ci.yml pull_request trigger must set types: [opened, synchronize, reopened, edited] with no path filter. Repair: set pull_request.types to [opened, synchronize, reopened, edited] with no paths or paths-ignore.",
  ],
  [
    "a path filter on push",
    GENERATED_WORKFLOW.replace(
      "    branches: [main]\n",
      "    branches: [main]\n    paths-ignore: [README.md]\n",
    ),
    "recipe .github/workflows/ci.yml push trigger must target branches: [main] with no path filter. Repair: set push.branches to [main] with no paths or paths-ignore.",
  ],
  [
    "a branch check command other than bun run check:branch",
    GENERATED_WORKFLOW.replace("bun run check:branch", "bun test"),
    STEPS_MESSAGE,
  ],
  [
    "a shallow checkout without fetch-depth: 0",
    GENERATED_WORKFLOW.replace("        with:\n          fetch-depth: 0\n", ""),
    STEPS_MESSAGE,
  ],
  [
    "a growth check step without EVENT_NAME",
    GENERATED_WORKFLOW.replace(
      "          EVENT_NAME: ${{ github.event_name }}\n",
      "",
    ),
    STEPS_MESSAGE,
  ],
  [
    "a workflow with no cache save from main only",
    GENERATED_WORKFLOW.slice(
      0,
      GENERATED_WORKFLOW.indexOf("      - name: Save the Turborepo task cache"),
    ),
    STEPS_MESSAGE,
  ],
  [
    "a Turborepo step without the affected or force flag",
    GENERATED_WORKFLOW.replace(' "$TURBO_FLAG"', ""),
    STEPS_MESSAGE,
  ],
  [
    "omitted concurrency",
    GENERATED_WORKFLOW.replace(
      "concurrency:\n  group: ${{ github.workflow }}-${{ github.repository }}-${{ github.event.pull_request.number || github.run_id }}\n  cancel-in-progress: true\n\n",
      "",
    ),
    "recipe .github/workflows/ci.yml must cancel stale pull request runs without cancelling pushes to the default branch. Repair: set top-level concurrency with group: ${{ github.workflow }}-${{ github.repository }}-${{ github.event.pull_request.number || github.run_id }} and cancel-in-progress: true.",
  ],
  [
    "concurrency grouping on github.ref that cancels pushes to main",
    GENERATED_WORKFLOW.replace(
      "github.repository }}-${{ github.event.pull_request.number || github.run_id",
      "github.ref",
    ),
    "recipe .github/workflows/ci.yml must cancel stale pull request runs without cancelling pushes to the default branch. Repair: set top-level concurrency with group: ${{ github.workflow }}-${{ github.repository }}-${{ github.event.pull_request.number || github.run_id }} and cancel-in-progress: true.",
  ],
  [
    "omitted timeout-minutes",
    GENERATED_WORKFLOW.replace("    timeout-minutes: 15\n", ""),
    "recipe .github/workflows/ci.yml job check has no positive timeout-minutes bound. Repair: set timeout-minutes to a positive integer on jobs.check.",
  ],
  [
    "unguarded nightly schedule",
    GENERATED_WORKFLOW.replace(
      "    if: github.event_name != 'schedule' || vars.ENABLE_NIGHTLY == 'true'\n",
      "",
    ),
    "recipe .github/workflows/ci.yml job check must keep scheduled nightly runs off unless opted in. Repair: set if: github.event_name != 'schedule' || vars.ENABLE_NIGHTLY == 'true' on jobs.check.",
  ],
  [
    "a GitHub secret reference",
    `${GENERATED_WORKFLOW}      - env:\n          TOKEN: \${{ secrets.TOKEN }}\n        run: true\n`,
    "recipe .github/workflows/ci.yml references GitHub secrets. Repair: keep secrets out of generated-repository/hosted-check/ci.yml.",
  ],
])(
  "%s fails, naming the problem and repair",
  async (_fault, content, message) => {
    expect(
      await problemsFor({ ".github/workflows/ci.yml": content }),
    ).toContain(message);
  },
);

test("when the template moves an action pin and the generated workflow does not, the check fails", async () => {
  const movedTemplate = tree({
    "package.json": `${JSON.stringify(bunSupportFloor("1.4.5"))}\n`,
    ".github/workflows/ci.yml": TEMPLATE_WORKFLOW.replace(
      "actions/checkout@v4",
      "actions/checkout@v5",
    ),
  });
  expect(
    await problemsFor(
      { ".github/workflows/ci.yml": GENERATED_WORKFLOW },
      movedTemplate,
    ),
  ).toEqual([
    "recipe .github/workflows/ci.yml job check step #1 uses actions/checkout@v4, and the template pins actions/checkout@v5. Repair: set uses: actions/checkout@v5 in generated-repository/hosted-check/ci.yml.",
  ]);
});

const GROWTH_STEP_NAME = "Check Fallow recorded hits did not grow";
const BUILD_AND_TEST_STEP_NAME =
  "Build and test what this pull request can affect, or everything uncached on main and nightly";
const CANCELLED_WIKI_CORE_CHECK_JOB_NEEDED_MINUTES = 10 + 3 / 60;

function stepBlocks(workflow: string): {
  head: string;
  steps: string[];
} {
  const [head = "", ...steps] = workflow.split(/(?=^ {6}- )/m);
  return { head, steps };
}

const fixtureSteps = stepBlocks(GENERATED_WORKFLOW).steps;
const growthIndex = fixtureSteps.findIndex((step) =>
  step.includes(GROWTH_STEP_NAME),
);
const growthLaterPositions = Array.from(
  { length: fixtureSteps.length - growthIndex - 1 },
  (_, offset) => growthIndex + 1 + offset,
);

test.each(growthLaterPositions)(
  "the Fallow recorded-hits growth check moved to step position %i, after build and test, fails",
  async (position) => {
    const { head, steps } = stepBlocks(GENERATED_WORKFLOW);
    const [growth] = steps.splice(growthIndex, 1);
    steps.splice(position, 0, growth ?? "");
    expect(
      await problemsFor({
        ".github/workflows/ci.yml": `${head}${steps.join("")}`,
      }),
    ).toContain(STEPS_MESSAGE);
  },
);

test.each([
  "generated-repository/hosted-check/ci.yml",
  "generated-repository/overlay/.github/workflows/hosted-check.yml",
])(
  "%s runs the Fallow recorded-hits growth check before build and test, in a check job bounded above the 10 min 3 s that Wiki Core's cancelled run 48959857834 needed (9 min 34 s to finish build and test, then the longest measured growth step, 29 s)",
  (path) => {
    const { document } = parseYamlFile(join(ROOT, path), path);
    const jobs =
      document === undefined ? undefined : asRecord(own(document, "jobs"));
    const check = jobs === undefined ? undefined : asRecord(own(jobs, "check"));
    const steps = check === undefined ? [] : own(check, "steps");
    const names = (Array.isArray(steps) ? steps : []).map((step) => {
      const record = asRecord(step);
      return record === undefined ? undefined : own(record, "name");
    });
    const bound =
      check === undefined ? undefined : own(check, "timeout-minutes");
    expect([
      names.indexOf(GROWTH_STEP_NAME) >= 0,
      names.indexOf(GROWTH_STEP_NAME) < names.indexOf(BUILD_AND_TEST_STEP_NAME),
      typeof bound === "number" &&
        bound > CANCELLED_WIKI_CORE_CHECK_JOB_NEEDED_MINUTES,
    ]).toEqual([true, true, true]);
  },
);
