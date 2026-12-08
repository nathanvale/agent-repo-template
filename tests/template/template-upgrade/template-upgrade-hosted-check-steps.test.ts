import { expect, test } from "bun:test";
import { HOSTED_CHECK_WORKFLOW_FILE } from "../../../src/repository-settings/workflow-checks.ts";
import { findHostedCheckMissingSteps } from "../../../src/template-upgrade-hosted-check.ts";
import type {
  TemplateUpgradeOutcome,
  TemplateUpgradeRow,
} from "../../../src/template-upgrade/merge/merge.ts";

function workflowRow(outcome: TemplateUpgradeOutcome): TemplateUpgradeRow {
  return {
    path: HOSTED_CHECK_WORKFLOW_FILE,
    ownerLabel: "shared",
    outcome,
  };
}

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
const SHELL_SEPARATORS: readonly string[] = [
  " && ",
  " || ",
  "; ",
  " | ",
  " & ",
  "\n",
];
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
      return `bun run --env-file .env ${name}`;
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

function makeStepNames(prefix: string, count: number): readonly string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}:step${index}`);
}

function buildGeneratedScriptsMap(
  seed: number,
  groups: {
    readonly staticSteps: readonly string[];
    readonly testSteps: readonly string[];
    readonly buildSteps: readonly string[];
    readonly extraSteps: readonly string[];
  },
  flags: {
    readonly includeCycle: boolean;
    readonly duplicateFirstExtra: boolean;
    readonly includeUndetermined: boolean;
  },
): Record<string, string> {
  const { staticSteps, testSteps, buildSteps, extraSteps } = groups;
  const scripts: Record<string, string> = {
    "check:static": joinWithSeparators(
      [
        ...staticSteps.map((name, i) => formatStepInvocation(name, seed + i)),
        ...(flags.includeCycle ? ["bun run cycle:a"] : []),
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
  if (flags.includeCycle) {
    scripts["cycle:a"] = "bun run cycle:b";
    scripts["cycle:b"] = "bun run check:static";
  }
  const checkSegments: string[] = [
    "bun run check:static",
    "bun run check:branch",
    NON_BUN_SEGMENTS[seed % NON_BUN_SEGMENTS.length] ?? "eslint .",
    ...staticSteps.map((name, i) => formatStepInvocation(name, seed + i + 3)),
    ...testSteps.map((name, i) => formatStepInvocation(name, seed + i + 4)),
    ...buildSteps.map((name, i) => formatStepInvocation(name, seed + i + 5)),
    ...extraSteps.map((name, i) => formatStepInvocation(name, seed + i + 6)),
  ];
  if (flags.duplicateFirstExtra && extraSteps[0] !== undefined) {
    checkSegments.push(formatStepInvocation(extraSteps[0], seed + 7));
  }
  if (flags.includeCycle) {
    checkSegments.push("bun run cycle:b");
  }
  if (flags.includeUndetermined) {
    checkSegments.push("bun run $DYNAMIC_STEP");
  }
  scripts.check = joinWithSeparators(checkSegments, seed, 3);
  return scripts;
}

function buildGeneratedScriptsCase(seed: number): {
  readonly packageJsonText: string;
  readonly expectedMissing: readonly string[];
  readonly changingOutcome: TemplateUpgradeOutcome;
  readonly unchangedOutcome: TemplateUpgradeOutcome;
} {
  const staticSteps = makeStepNames("static", seed % 3);
  const testSteps = makeStepNames("test", Math.floor(seed / 3) % 2);
  const buildSteps = makeStepNames("build", Math.floor(seed / 6) % 2);
  const extraSteps = makeStepNames("extra", Math.floor(seed / 12) % 3);
  const includeUndetermined = (seed & 4) === 4;
  const scripts = buildGeneratedScriptsMap(
    seed,
    { staticSteps, testSteps, buildSteps, extraSteps },
    {
      includeCycle: (seed & 1) === 1,
      duplicateFirstExtra: (seed & 2) === 2,
      includeUndetermined,
    },
  );
  const expectedMissing = includeUndetermined
    ? [...extraSteps, "undetermined (bun run $DYNAMIC_STEP)"]
    : extraSteps;
  return {
    packageJsonText: JSON.stringify({ scripts }),
    expectedMissing,
    changingOutcome:
      CHANGING_OUTCOMES[seed % CHANGING_OUTCOMES.length] ?? "take",
    unchangedOutcome:
      UNCHANGED_OUTCOMES[seed % UNCHANGED_OUTCOMES.length] ?? "untouched",
  };
}

test("findHostedCheckMissingSteps reports smoke:node across every shell separator, wrapper, flag and short form", () => {
  const mustReportCases: readonly (readonly [string, string])[] = [
    ["semicolon separator", "bun run check:static; bun run smoke:node"],
    ["or separator", "bun run check:static || bun run smoke:node"],
    ["subshell brackets", "bun run check:static && (bun run smoke:node)"],
    [
      "env assignment prefix",
      "bun run check:static && FOO=1 bun run smoke:node",
    ],
    ["short bun <script> form", "bun run check:static && bun smoke:node"],
    ["pre-run flag", "bun run check:static && bun --bun run smoke:node"],
    [
      "post-run value flag",
      "bun run check:static && bun run --env-file .env smoke:node",
    ],
    [
      "post-run inline value flag",
      "bun run check:static && bun run --env-file=.env smoke:node",
    ],
    [
      "double-quoted script name",
      'bun run check:static && bun run "smoke:node"',
    ],
    [
      "trailing semicolon command",
      "bun run check:static && bun run smoke:node; echo done",
    ],
    ["pipe separator", "bun run check:static && bun run smoke:node | cat"],
    ["background separator", "bun run check:static & bun run smoke:node; wait"],
    ["newline separator", "bun run check:static\nbun run smoke:node"],
  ];

  for (const [label, check] of mustReportCases) {
    const scripts = {
      "check:static": "eslint .",
      test: "bun scripts/test-run.ts",
      build: "bun scripts/build-bundles.ts",
      "smoke:node": "bun --version",
      check,
    };
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow("take")],
        packageJsonText: JSON.stringify({ scripts }),
      }),
      label,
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

test("findHostedCheckMissingSteps treats check:branch as covered alone, in a chain and transitively", () => {
  const baseScripts = {
    "check:static": "eslint .",
    "check:branch": "bun scripts/check-recorded-hits-growth.ts",
    test: "bun scripts/test-run.ts",
    build: "bun scripts/build-bundles.ts",
    "smoke:node": "bun --version",
  };
  const cases: readonly (readonly [
    string,
    Record<string, string>,
    readonly string[],
  ])[] = [
    [
      "check:branch alone",
      { ...baseScripts, check: "bun run check:branch" },
      [],
    ],
    [
      "check:branch in && chain",
      { ...baseScripts, check: "bun run check:static && bun run check:branch" },
      [],
    ],
    [
      "positive control with uncovered step alongside check:branch",
      {
        ...baseScripts,
        check:
          "bun run check:static && bun run check:branch && bun run smoke:node",
      },
      ["smoke:node"],
    ],
    [
      "transitive step inside check:branch",
      {
        ...baseScripts,
        "check:branch": "bun run branch:hits",
        "branch:hits": "bun scripts/check-recorded-hits-growth.ts",
        check: "bun run check:static && bun run branch:hits",
      },
      [],
    ],
  ];

  for (const [label, scripts, expected] of cases) {
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow("take")],
        packageJsonText: JSON.stringify({ scripts }),
      }),
      label,
    ).toEqual(expected);
  }
});

test("findHostedCheckMissingSteps reports unclassifiable bun segments as undetermined rather than dropping them", () => {
  const undeterminedCases: readonly (readonly [string, string, string])[] = [
    [
      "dynamic script name",
      "bun run check:static && bun run $STEP",
      "bun run $STEP",
    ],
    [
      "unknown flag before script name",
      "bun run check:static && bun run --unknown-flag smoke:node",
      "bun run --unknown-flag smoke:node",
    ],
    [
      "wrapper command invoking bun",
      "bun run check:static && time bun run smoke:node",
      "time bun run smoke:node",
    ],
    [
      "missing value for value flag",
      "bun run check:static && bun run --env-file",
      "bun run --env-file",
    ],
    [
      "--cwd flag in check",
      "bun run check:static && bun run --cwd packages/api smoke",
      "bun run --cwd packages/api smoke",
    ],
    [
      "--cwd= flag in check",
      "bun run check:static && bun run --cwd=packages/api smoke",
      "bun run --cwd=packages/api smoke",
    ],
    [
      "--filter flag in check",
      "bun run check:static && bun run --filter api smoke",
      "bun run --filter api smoke",
    ],
    [
      "--filter= flag in check",
      "bun run check:static && bun run --filter=api smoke",
      "bun run --filter=api smoke",
    ],
    [
      "-F flag in check",
      "bun run check:static && bun run -F api smoke",
      "bun run -F api smoke",
    ],
    [
      "pre-run --cwd flag in check",
      "bun run check:static && bun --cwd packages/api run smoke",
      "bun --cwd packages/api run smoke",
    ],
  ];

  for (const [label, check, expectedSegment] of undeterminedCases) {
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow("take")],
        packageJsonText: JSON.stringify({
          scripts: {
            "check:static": "eslint .",
            test: "bun scripts/test-run.ts",
            build: "bun scripts/build-bundles.ts",
            "smoke:node": "bun --version",
            check,
          },
        }),
      }),
      label,
    ).toEqual([`undetermined (${expectedSegment})`]);
  }
});

test("findHostedCheckMissingSteps does not count --cwd or --filter calls inside covered entries as covering root scripts", () => {
  const scopedTestCases: readonly (readonly [string, string])[] = [
    ["--cwd inside test", "bun run --cwd packages/api smoke"],
    ["--cwd= inside test", "bun run --cwd=packages/api smoke"],
    ["--filter inside test", "bun run --filter api smoke"],
    ["--filter= inside test", "bun run --filter=api smoke"],
    ["-F inside test", "bun run -F api smoke"],
    ["pre-run --cwd inside test", "bun --cwd packages/api run smoke"],
  ];

  for (const [label, testScript] of scopedTestCases) {
    expect(
      findHostedCheckMissingSteps({
        rows: [workflowRow("take")],
        packageJsonText: JSON.stringify({
          scripts: {
            "check:static": "eslint .",
            test: testScript,
            build: "bun scripts/build-bundles.ts",
            smoke: "bun --version",
            check: "bun run check:static && bun run smoke",
          },
        }),
      }),
      label,
    ).toEqual(["smoke"]);
  }

  expect(
    findHostedCheckMissingSteps({
      rows: [workflowRow("take")],
      packageJsonText: JSON.stringify({
        scripts: {
          "check:static": "eslint .",
          test: "bun run smoke",
          build: "bun scripts/build-bundles.ts",
          smoke: "bun --version",
          check: "bun run check:static && bun run smoke",
        },
      }),
    }),
    "positive control without --cwd or --filter",
  ).toEqual([]);
});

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
