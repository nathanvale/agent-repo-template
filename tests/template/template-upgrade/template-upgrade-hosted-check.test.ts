import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPlainRecord } from "../../../src/repository-settings/settings-definition.ts";
import { HOSTED_CHECK_WORKFLOW_FILE } from "../../../src/repository-settings/workflow-checks.ts";
import { findHostedCheckMissingSteps } from "../../../src/template-upgrade-hosted-check.ts";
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

const EXPECTED_REPAIR_ORACLE =
  "Repair: move the step into the package's test or build task, or into check:static.";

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
    path: HOSTED_CHECK_WORKFLOW_FILE,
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
    expect(planned.stdout).toContain(EXPECTED_REPAIR_ORACLE);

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
  processWatchdog(4),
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
    expect(testPlanned.stdout).not.toContain(EXPECTED_REPAIR_ORACLE);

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
    expect(staticPlanned.stdout).not.toContain(EXPECTED_REPAIR_ORACLE);
  },
  processWatchdog(4),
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
    expect(planned.stdout).not.toContain(EXPECTED_REPAIR_ORACLE);
  },
  processWatchdog(4),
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
const SHELL_SEPARATORS: readonly string[] = [" && ", " || ", "; ", " | ", "\n"];
const NON_BUN_SEGMENTS: readonly string[] = [
  "turbo run build test --output-logs=errors-only",
  "eslint .",
  "bun scripts/check.ts",
  "bun run src/cli.ts",
  "bun run ./scripts/smoke.mjs",
];

function formatStepInvocation(name: string, variant: number): string {
  switch (variant % 9) {
    case 0:
      return `bun run ${name}`;
    case 1:
      return `bun run --silent ${name}`;
    case 2:
      return `bun --bun run ${name}`;
    case 3:
      return `bun run --cwd . ${name}`;
    case 4:
      return `bun run "${name}"`;
    case 5:
      return `FOO=1 bun run ${name}`;
    case 6:
      return `(bun run ${name})`;
    case 7:
      return `bun ${name}`;
    default:
      return `bun run -s --if-present ${name}`;
  }
}

function joinWithSeparators(
  segments: readonly string[],
  seed: number,
  offset: number,
): string {
  let result = "";
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index] ?? "";
    if (index > 0) {
      const separator =
        SHELL_SEPARATORS[(seed + offset + index) % SHELL_SEPARATORS.length] ??
        " && ";
      result += separator;
    }
    result += segment;
  }
  return result;
}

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
  const includeUndetermined = (seed & 4) === 4;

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

  const scripts: Record<string, string> = {
    "check:static": joinWithSeparators(
      [
        ...staticSteps.map((name, i) => formatStepInvocation(name, seed + i)),
        ...(includeCycle ? ["bun run cycle:a"] : []),
        "turbo boundaries",
      ],
      seed,
      0,
    ),
    test: joinWithSeparators(
      [
        "bun scripts/test-run.ts",
        ...testSteps.map((name, i) => formatStepInvocation(name, seed + i + 1)),
      ],
      seed,
      1,
    ),
    build: joinWithSeparators(
      [
        "bun scripts/build-bundles.ts",
        ...buildSteps.map((name, i) =>
          formatStepInvocation(name, seed + i + 2),
        ),
      ],
      seed,
      2,
    ),
  };
  for (const name of [
    ...staticSteps,
    ...testSteps,
    ...buildSteps,
    ...extraSteps,
  ]) {
    scripts[name] = "echo ok";
  }
  if (includeCycle) {
    scripts["cycle:a"] = "bun run cycle:b";
    scripts["cycle:b"] = "bun run check:static";
  }

  const undeterminedSegment = "bun run $DYNAMIC_STEP";
  const checkSegments: string[] = [
    "bun run check:static",
    NON_BUN_SEGMENTS[seed % NON_BUN_SEGMENTS.length] ?? "eslint .",
    ...staticSteps.map((name, i) => formatStepInvocation(name, seed + i + 3)),
    ...testSteps.map((name, i) => formatStepInvocation(name, seed + i + 4)),
    ...buildSteps.map((name, i) => formatStepInvocation(name, seed + i + 5)),
    ...extraSteps.map((name, i) => formatStepInvocation(name, seed + i + 6)),
    ...(duplicateFirstExtra && extraSteps[0] !== undefined
      ? [formatStepInvocation(extraSteps[0], seed + 7)]
      : []),
    ...(includeCycle ? ["bun run cycle:b"] : []),
    ...(includeUndetermined ? [undeterminedSegment] : []),
  ];
  scripts.check = joinWithSeparators(checkSegments, seed, 3);

  return {
    packageJsonText: JSON.stringify({ scripts }),
    expectedMissing: [
      ...extraSteps,
      ...(includeUndetermined ? [`undetermined (${undeterminedSegment})`] : []),
    ],
    changingOutcome:
      CHANGING_OUTCOMES[seed % CHANGING_OUTCOMES.length] ?? "take",
    unchangedOutcome:
      UNCHANGED_OUTCOMES[seed % UNCHANGED_OUTCOMES.length] ?? "untouched",
  };
}

test("findHostedCheckMissingSteps reports smoke:node across every shell separator, wrapper, flag and short form", () => {
  const mustReportCases: readonly {
    readonly label: string;
    readonly check: string;
  }[] = [
    {
      label: "semicolon separator",
      check: "bun run check:static; bun run smoke:node",
    },
    {
      label: "or separator",
      check: "bun run check:static || bun run smoke:node",
    },
    {
      label: "subshell brackets",
      check: "bun run check:static && (bun run smoke:node)",
    },
    {
      label: "env assignment prefix",
      check: "bun run check:static && FOO=1 bun run smoke:node",
    },
    {
      label: "short bun <script> form",
      check: "bun run check:static && bun smoke:node",
    },
    {
      label: "pre-run flag",
      check: "bun run check:static && bun --bun run smoke:node",
    },
    {
      label: "post-run value flag",
      check: "bun run check:static && bun run --cwd . smoke:node",
    },
    {
      label: "double-quoted script name",
      check: 'bun run check:static && bun run "smoke:node"',
    },
    {
      label: "trailing semicolon command",
      check: "bun run check:static && bun run smoke:node; echo done",
    },
    {
      label: "pipe separator",
      check: "bun run check:static && bun run smoke:node | cat",
    },
    {
      label: "newline separator",
      check: "bun run check:static\nbun run smoke:node",
    },
  ];

  for (const testCase of mustReportCases) {
    const scripts = {
      "check:static": "eslint .",
      test: "bun scripts/test-run.ts",
      build: "bun scripts/build-bundles.ts",
      "smoke:node": "bun --version",
      check: testCase.check,
    };
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow("take")],
        packageJsonText: JSON.stringify({ scripts }),
      }),
      testCase.label,
    ).toEqual(["smoke:node"]);
  }

  expect(
    findHostedCheckMissingSteps({
      rows: [workflowRow("take")],
      packageJsonText: JSON.stringify({
        scripts: {
          "check:static": "eslint .",
          test: "bun scripts/test-run.ts; bun run smoke:node",
          build: "bun scripts/build-bundles.ts",
          "smoke:node": "bun --version",
          check: "bun run check:static && bun run smoke:node",
        },
      }),
    }),
    "covered-side semicolon",
  ).toEqual([]);
});

test("findHostedCheckMissingSteps reports unclassifiable bun segments as undetermined rather than dropping them", () => {
  const undeterminedCases: readonly {
    readonly label: string;
    readonly check: string;
    readonly expectedSegment: string;
  }[] = [
    {
      label: "dynamic script name",
      check: "bun run check:static && bun run $STEP",
      expectedSegment: "bun run $STEP",
    },
    {
      label: "unknown flag before script name",
      check: "bun run check:static && bun run --unknown-flag smoke:node",
      expectedSegment: "bun run --unknown-flag smoke:node",
    },
    {
      label: "wrapper command invoking bun",
      check: "bun run check:static && time bun run smoke:node",
      expectedSegment: "time bun run smoke:node",
    },
    {
      label: "missing value for value flag",
      check: "bun run check:static && bun run --cwd",
      expectedSegment: "bun run --cwd",
    },
  ];

  for (const testCase of undeterminedCases) {
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow("take")],
        packageJsonText: JSON.stringify({
          scripts: {
            "check:static": "eslint .",
            test: "bun scripts/test-run.ts",
            build: "bun scripts/build-bundles.ts",
            "smoke:node": "bun --version",
            check: testCase.check,
          },
        }),
      }),
      testCase.label,
    ).toEqual([`undetermined (${testCase.expectedSegment})`]);
  }
});

test(
  "upgrade plan reports an undetermined bun segment with a Repair line",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-undetermined-step-repo",
    );
    updatePackageScripts(
      repository,
      (scripts) => {
        scripts.check = `${scripts.check ?? ""} && bun run $EXTRA_STEP`;
      },
      "add undetermined bun step to check script",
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
    expect(planned.stdout).toContain("  - undetermined (bun run $EXTRA_STEP):");
    expect(planned.stdout).toContain(EXPECTED_REPAIR_ORACLE);
  },
  processWatchdog(4),
);

test("findHostedCheckMissingSteps classifies generated check chains across shell forms, flags, nesting, cycles and workflow outcomes", () => {
  for (let seed = 0; seed < 64; seed += 1) {
    const generated = buildGeneratedScriptsCase(seed);
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow(generated.changingOutcome)],
        packageJsonText: generated.packageJsonText,
      }),
      `seed ${seed} changing`,
    ).toEqual(generated.expectedMissing);

    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow(generated.unchangedOutcome)],
        packageJsonText: generated.packageJsonText,
      }),
      `seed ${seed} unchanged`,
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
