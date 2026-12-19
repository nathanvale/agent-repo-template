export type Plant = {
  readonly landed: unknown;
  readonly grown: readonly unknown[];
  readonly shrunk: unknown;
  readonly approved: unknown;
};

export const suppression = (count: number, extra: object = {}) => ({
  "repository/tests-use-test-folder": { count, ...extra },
});

export const health = (identities: object, extra: object = {}) => ({
  kind: "health",
  finding_counts: {},
  identity_finding_counts: identities,
  runtime_coverage_findings: [],
  target_keys: [],
  ...extra,
});

const targetKey = "src/cli-error.ts:high impact";
const codeWeight = {
  "src/cli-error.ts\u0000codeWeight": { complexity_critical: { count: 1 } },
};
const doneLine = {
  path: "scripts/doctor.ts",
  export: "doneLine",
  reason: "Only the spawned doctor calls it.",
};
const zorp = { word: "zorp", reason: "A ledger term." };
const landedGap = {
  path: "src/bootstrap/bootstrap.ts",
  export: "main",
  reason: "r",
};
const landedTestOnly = { path: "src/a.ts", export: "parseBlockMarker" };
const landedHit = { path: "docs/host.md", word: "host", reason: "r" };
const landedTerm = { term: "Fixture term", reason: "r", ticket: "MAG-1" };
const landedWord = { word: "apply", reason: "r" };
const landedFlaky = {
  package: "bun-typescript-template",
  file: "tests/template/a.test.ts",
  name: "flaky case",
  reason: "r",
};
const otherFlaky = {
  package: "bun-typescript-template",
  file: "tests/template/b.test.ts",
  name: "new flaky case",
  reason: "r",
};
const landedPendingRule = {
  rule: "repository/no-comments",
  reason: "Pending follow-up slice.",
};
const otherPendingRule = {
  rule: "repository/tests-no-only",
  reason: "Pending follow-up slice.",
};

const landedSurface = {
  exports: ["src/**/*.ts"],
  consumedExports: [],
  importers: [],
  contentPaths: ["wiki/**/*.md"],
};
const grownContentPaths = ["wiki/**/*.md", "notes/**/*.md"];

export const plants = new Map<string, Plant>([
  [
    "public-surface.json",
    {
      landed: landedSurface,
      grown: [
        { ...landedSurface, contentPaths: grownContentPaths },
        {
          ...landedSurface,
          contentPaths: grownContentPaths,
          approved: { contentPaths: { "wiki/**/*.md": "MAG-1" } },
        },
      ],
      shrunk: { ...landedSurface, contentPaths: [] },
      approved: {
        ...landedSurface,
        contentPaths: grownContentPaths,
        approved: { contentPaths: { "notes/**/*.md": "MAG-1" } },
      },
    },
  ],
  [
    "recorded-hits/names-check.json",
    {
      landed: { hits: [landedHit] },
      grown: [{ hits: [landedHit, { ...landedHit, path: "docs/proof.md" }] }],
      shrunk: { hits: [] },
      approved: {
        hits: [landedHit, { ...landedHit, path: "a.md", approved: "MAG-1" }],
      },
    },
  ],
  [
    "recorded-hits/prose-vocabulary.json",
    {
      landed: { hits: [landedHit] },
      grown: [{ hits: [landedHit, { ...landedHit, path: "docs/proof.md" }] }],
      shrunk: { hits: [] },
      approved: {
        hits: [landedHit, { ...landedHit, path: "a.md", approved: "MAG-1" }],
      },
    },
  ],
  [
    "recorded-hits/unused-terms.json",
    {
      landed: { terms: [landedTerm] },
      grown: [{ terms: [landedTerm, { ...landedTerm, term: "Other term" }] }],
      shrunk: { terms: [] },
      approved: {
        terms: [landedTerm, { ...landedTerm, term: "B", approved: "MAG-1" }],
      },
    },
  ],
  [
    "names-plain-words.json",
    {
      landed: { words: [landedWord] },
      grown: [{ words: [landedWord, zorp] }],
      shrunk: { words: [] },
      approved: { words: [landedWord, { ...zorp, approved: "MAG-1" }] },
    },
  ],
  [
    "tests/template/standards/coverage-gaps-recorded-hits.json",
    {
      landed: { hits: [landedGap] },
      grown: [{ hits: [landedGap, doneLine] }],
      shrunk: { hits: [] },
      approved: { hits: [landedGap, { ...doneLine, approved: "MAG-1" }] },
    },
  ],
  [
    "recorded-hits/file-size.json",
    {
      landed: {
        "a.json": { lifetime: "temporary", reason: "r", tokens: 5_001 },
      },
      grown: [
        { "a.json": { lifetime: "standing", reason: "r" } },
        { "a.json": { lifetime: "temporary", reason: "r", tokens: 5_002 } },
        {
          "a.json": { lifetime: "temporary", reason: "r", tokens: 5_001 },
          "b.json": { lifetime: "standing", reason: "r" },
        },
      ],
      shrunk: {},
      approved: {
        "a.json": { lifetime: "temporary", reason: "r", tokens: 5_001 },
        "b.json": {
          lifetime: "standing",
          reason: "r",
          approved: "MAG-1",
        },
      },
    },
  ],
  [
    "recorded-hits/eslint-suppressions.json",
    {
      landed: { "tests/a.test.ts": suppression(2) },
      grown: [
        { "tests/a.test.ts": suppression(3) },
        {
          "tests/a.test.ts": suppression(2),
          "src/cli-error.ts": {
            "repository/no-locale-compare": { count: 1 },
          },
        },
      ],
      shrunk: { "tests/a.test.ts": suppression(1) },
      approved: { "tests/a.test.ts": suppression(3, { approved: "MAG-1" }) },
    },
  ],
  [
    "recorded-hits/fallow-health.json",
    {
      landed: health({}),
      grown: [
        health(codeWeight),
        health({}, { runtime_coverage_findings: ["src/cli-error.ts:fn"] }),
        health({}, { target_keys: [targetKey] }),
        health(
          {},
          {
            target_keys: [targetKey],
            approved: { runtime_coverage_findings: { [targetKey]: "MAG-1" } },
          },
        ),
      ],
      shrunk: health({}),
      approved: health(
        {
          "src/cli-error.ts\u0000codeWeight": {
            complexity_critical: { count: 1, approved: "MAG-1" },
          },
        },
        {
          target_keys: [targetKey],
          approved: { target_keys: { [targetKey]: "MAG-1" } },
        },
      ),
    },
  ],
  [
    "recorded-hits/fallow-test-only-exports.json",
    {
      landed: { about: "a", hits: [landedTestOnly] },
      grown: [
        {
          hits: [landedTestOnly, { ...landedTestOnly, export: "otherHook" }],
        },
      ],
      shrunk: { hits: [] },
      approved: {
        hits: [
          landedTestOnly,
          { ...landedTestOnly, export: "otherHook", approved: "MAG-1" },
        ],
      },
    },
  ],
  [
    "recorded-hits/flaky-tests.json",
    {
      landed: { tests: [landedFlaky] },
      grown: [{ tests: [landedFlaky, otherFlaky] }],
      shrunk: { tests: [] },
      approved: {
        tests: [landedFlaky, { ...otherFlaky, approved: "MAG-1" }],
      },
    },
  ],
  [
    "recorded-hits/bypass-rows-pending.json",
    {
      landed: { rules: [landedPendingRule] },
      grown: [{ rules: [landedPendingRule, otherPendingRule] }],
      shrunk: { rules: [] },
      approved: {
        rules: [landedPendingRule, { ...otherPendingRule, approved: "MAG-1" }],
      },
    },
  ],
  [
    "recorded-hits/in-process-functions.json",
    {
      landed: {
        files: {
          "src/a.ts": { unhit: 2, reason: "r" },
          "src/b.ts": { absent: true, reason: "r" },
        },
      },
      grown: [
        {
          files: {
            "src/a.ts": { unhit: 3, reason: "r" },
            "src/b.ts": { absent: true, reason: "r" },
          },
        },
        {
          files: {
            "src/a.ts": { absent: true, reason: "r" },
            "src/b.ts": { absent: true, reason: "r" },
          },
        },
        {
          files: {
            "src/a.ts": { unhit: 2, reason: "r" },
            "src/b.ts": { absent: true, reason: "r" },
            "src/c.ts": { unhit: 1, reason: "r" },
          },
        },
      ],
      shrunk: {
        files: {
          "src/a.ts": { unhit: 1, reason: "r" },
          "src/b.ts": { unhit: 2, reason: "r" },
        },
      },
      approved: {
        files: {
          "src/a.ts": { unhit: 3, reason: "r", approved: "MAG-1" },
          "src/b.ts": { absent: true, reason: "r" },
          "src/c.ts": { unhit: 1, reason: "r", approved: "MAG-1" },
        },
      },
    },
  ],
]);
