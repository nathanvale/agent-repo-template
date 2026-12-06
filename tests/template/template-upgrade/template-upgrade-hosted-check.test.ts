import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  findHostedCheckMissingSteps,
  HOSTED_CHECK_MISSING_STEP_REPAIR,
  HOSTED_CHECK_WORKFLOW_PATH,
} from "../../../src/template-upgrade-hosted-check.ts";
import type {
  TemplateUpgradeOutcome,
  TemplateUpgradeRow,
} from "../../../src/template-upgrade-merge.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

const EXPECTED_REPAIR =
  "Repair: move the step into the package's test or build task, or into check:static.";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function updatePackageScripts(
  repository: string,
  mutate: (scripts: Record<string, string>) => void,
  message: string,
): void {
  const packagePath = join(repository, "package.json");
  const parsed: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.scripts)) {
    throw new Error("expected package.json with scripts object");
  }
  const scripts: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.scripts)) {
    if (typeof value === "string") {
      scripts[key] = value;
    }
  }
  mutate(scripts);
  parsed.scripts = scripts;
  writeFileSync(packagePath, `${JSON.stringify(parsed, null, 2)}\n`);
  git(repository, "add", "--", "package.json");
  git(repository, "commit", "--quiet", "-m", message);
}

function commitHostedCheckChange(templateClone: string): string {
  const workflowPath = join(
    templateClone,
    "generated-repository/hosted-check/ci.yml",
  );
  const text = readFileSync(workflowPath, "utf8");
  writeFileSync(workflowPath, `${text}# updated hosted check\n`);
  git(templateClone, "add", "--", "generated-repository/hosted-check/ci.yml");
  git(templateClone, "commit", "--quiet", "-m", "update hosted check workflow");
  return git(templateClone, "rev-parse", "HEAD");
}

function commitNonWorkflowTemplateChange(templateClone: string): string {
  const fallowPath = join(
    templateClone,
    "generated-repository/settings/.fallowrc.json",
  );
  const text = readFileSync(fallowPath, "utf8");
  writeFileSync(
    fallowPath,
    text.replace(
      '    "scripts/process-runner.ts",',
      '    "scripts/process-runner.ts",\n    ".cache-extra/**",',
    ),
  );
  git(
    templateClone,
    "add",
    "--",
    "generated-repository/settings/.fallowrc.json",
  );
  git(templateClone, "commit", "--quiet", "-m", "update fallow ignore list");
  return git(templateClone, "rev-parse", "HEAD");
}

function workflowRow(outcome: TemplateUpgradeOutcome): TemplateUpgradeRow {
  return {
    path: HOSTED_CHECK_WORKFLOW_PATH,
    ownerLabel: "shared",
    outcome,
  };
}

test(
  "upgrade plan names check steps the new hosted check will stop running with a Repair line",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-missing-step-repo",
    );
    updatePackageScripts(
      repository,
      (scripts) => {
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "add smoke:node to check script",
    );
    const targetCommit = commitHostedCheckChange(templateClone);

    const env = templateUpgradeEnv();
    const planOut = captureStream(process.stdout);
    const planErr = captureStream(process.stderr);
    const planned = await invokeTemplateUpgradeMain(
      planOut,
      planErr,
      ["plan", "--repository", repository, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );

    expect(planned.exitCode).toBe(0);
    expect(planned.stdout).toContain(
      "Hosted check will stop running these check steps:",
    );
    expect(planned.stdout).toContain("  - smoke:node:");
    expect(planned.stdout).toContain(EXPECTED_REPAIR);

    const jsonOut = captureStream(process.stdout);
    const jsonErr = captureStream(process.stderr);
    const plannedJson = await invokeTemplateUpgradeMain(
      jsonOut,
      jsonErr,
      ["plan", "--json", "--repository", repository, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(plannedJson.exitCode).toBe(0);
    const payload: unknown = JSON.parse(plannedJson.stdout);
    if (!isPlainRecord(payload)) {
      throw new Error("expected JSON object from upgrade plan --json");
    }
    expect(payload.hostedCheckMissingSteps).toEqual(["smoke:node"]);
  },
  processWatchdog(120_000),
);

test(
  "upgrade plan emits no missing-step line when the extra step already sits inside test or check:static",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitHostedCheckChange(templateClone);
    const env = templateUpgradeEnv();

    const insideTestRepo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-inside-test-repo",
    );
    updatePackageScripts(
      insideTestRepo,
      (scripts) => {
        scripts.test = `${scripts.test ?? ""} && bun run smoke:node`;
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "run smoke:node inside test",
    );

    const testPlanOut = captureStream(process.stdout);
    const testPlanErr = captureStream(process.stderr);
    const testPlanned = await invokeTemplateUpgradeMain(
      testPlanOut,
      testPlanErr,
      ["plan", "--repository", insideTestRepo, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(testPlanned.exitCode).toBe(0);
    expect(testPlanned.stdout).not.toContain("smoke:node");
    expect(testPlanned.stdout).not.toContain(HOSTED_CHECK_MISSING_STEP_REPAIR);

    const insideStaticRepo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-inside-static-repo",
    );
    updatePackageScripts(
      insideStaticRepo,
      (scripts) => {
        scripts["check:static"] =
          `${scripts["check:static"] ?? ""} && bun run smoke:node`;
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "run smoke:node inside check:static",
    );

    const staticPlanOut = captureStream(process.stdout);
    const staticPlanErr = captureStream(process.stderr);
    const staticPlanned = await invokeTemplateUpgradeMain(
      staticPlanOut,
      staticPlanErr,
      ["plan", "--repository", insideStaticRepo, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(staticPlanned.exitCode).toBe(0);
    expect(staticPlanned.stdout).not.toContain("smoke:node");
    expect(staticPlanned.stdout).not.toContain(
      HOSTED_CHECK_MISSING_STEP_REPAIR,
    );
  },
  processWatchdog(120_000),
);

test(
  "upgrade plan emits no missing-step line when the upgrade does not change the hosted check workflow",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-unchanged-repo",
    );
    updatePackageScripts(
      repository,
      (scripts) => {
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "add smoke:node to check script",
    );
    const targetCommit = commitNonWorkflowTemplateChange(templateClone);

    const env = templateUpgradeEnv();
    const planOut = captureStream(process.stdout);
    const planErr = captureStream(process.stderr);
    const planned = await invokeTemplateUpgradeMain(
      planOut,
      planErr,
      ["plan", "--repository", repository, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );

    expect(planned.exitCode).toBe(0);
    expect(planned.stdout).not.toContain("smoke:node");
    expect(planned.stdout).not.toContain(HOSTED_CHECK_MISSING_STEP_REPAIR);
  },
  processWatchdog(120_000),
);

const CHANGING_OUTCOMES: readonly TemplateUpgradeOutcome[] = [
  "take",
  "merge",
  "conflict",
];
const UNCHANGED_OUTCOMES: readonly TemplateUpgradeOutcome[] = [
  "untouched",
  "already-applied",
  "delete",
];
const BUN_FLAGS: readonly string[] = [
  "",
  "--silent ",
  "--bun ",
  "-s --if-present ",
];
const NON_BUN_SEGMENTS: readonly string[] = [
  "turbo run build test --output-logs=errors-only",
  "eslint .",
  "bun scripts/check.ts",
  "bun run src/cli.ts",
  "bun run ./scripts/smoke.mjs",
];

function buildGeneratedScriptsCase(seed: number): {
  readonly packageJsonText: string;
  readonly expectedMissing: readonly string[];
  readonly changingOutcome: TemplateUpgradeOutcome;
  readonly unchangedOutcome: TemplateUpgradeOutcome;
} {
  const staticCount = seed % 3;
  const testCount = Math.floor(seed / 3) % 2;
  const buildCount = Math.floor(seed / 6) % 2;
  const extraCount = Math.floor(seed / 12) % 3;
  const includeCycle = (seed & 1) === 1;
  const duplicateFirstExtra = (seed & 2) === 2;

  const staticSteps = Array.from(
    { length: staticCount },
    (_, index) => `static:step${index}`,
  );
  const testSteps = Array.from(
    { length: testCount },
    (_, index) => `test:step${index}`,
  );
  const buildSteps = Array.from(
    { length: buildCount },
    (_, index) => `build:step${index}`,
  );
  const extraSteps = Array.from(
    { length: extraCount },
    (_, index) => `extra:step${index}`,
  );

  const flagFor = (offset: number): string =>
    BUN_FLAGS[(seed + offset) % BUN_FLAGS.length] ?? "";

  const scripts: Record<string, string> = {
    "check:static": [
      ...staticSteps.map((name, i) => `bun run ${flagFor(i)}${name}`),
      ...(includeCycle ? ["bun run cycle:a"] : []),
      "turbo boundaries",
    ].join(" && "),
    test: [
      "bun scripts/test-run.ts",
      ...testSteps.map((name, i) => `bun run ${flagFor(i + 1)}${name}`),
    ].join(" && "),
    build: [
      "bun scripts/build-bundles.ts",
      ...buildSteps.map((name, i) => `bun run ${flagFor(i + 2)}${name}`),
    ].join(" && "),
  };
  if (includeCycle) {
    scripts["cycle:a"] = "bun run cycle:b";
    scripts["cycle:b"] = "bun run check:static";
  }

  const checkSegments: string[] = [
    "bun run check:static",
    NON_BUN_SEGMENTS[seed % NON_BUN_SEGMENTS.length] ?? "eslint .",
    ...staticSteps.map((name, i) => `bun run ${flagFor(i + 3)}${name}`),
    ...testSteps.map((name) => `bun run ${name}`),
    ...buildSteps.map((name) => `bun run ${name}`),
    ...extraSteps.map((name, i) => `bun run ${flagFor(i + 4)}${name}`),
    ...(duplicateFirstExtra && extraSteps[0] !== undefined
      ? [`bun run ${extraSteps[0]}`]
      : []),
    ...(includeCycle ? ["bun run cycle:b"] : []),
  ];
  scripts.check = checkSegments.join(" && ");

  return {
    packageJsonText: JSON.stringify({ scripts }),
    expectedMissing: extraSteps,
    changingOutcome:
      CHANGING_OUTCOMES[seed % CHANGING_OUTCOMES.length] ?? "take",
    unchangedOutcome:
      UNCHANGED_OUTCOMES[seed % UNCHANGED_OUTCOMES.length] ?? "untouched",
  };
}

test("findHostedCheckMissingSteps classifies generated check chains across flags, nesting, cycles and workflow outcomes", () => {
  for (let seed = 0; seed < 64; seed += 1) {
    const generated = buildGeneratedScriptsCase(seed);
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow(generated.changingOutcome)],
        packageJsonText: generated.packageJsonText,
      }),
    ).toEqual(generated.expectedMissing);

    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow(generated.unchangedOutcome)],
        packageJsonText: generated.packageJsonText,
      }),
    ).toEqual([]);
  }

  expect(
    findHostedCheckMissingSteps({
      rows: [],
      packageJsonText: JSON.stringify({
        scripts: { check: "bun run smoke:node" },
      }),
    }),
  ).toEqual([]);
  expect(
    findHostedCheckMissingSteps({
      rows: [workflowRow("take")],
      packageJsonText: "{not valid json",
    }),
  ).toEqual([]);
  expect(
    findHostedCheckMissingSteps({
      rows: [workflowRow("take")],
      packageJsonText: undefined,
    }),
  ).toEqual([]);
});
