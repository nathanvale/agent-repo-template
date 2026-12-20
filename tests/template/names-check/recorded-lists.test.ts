import { expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  recordedAdditionProblems,
  recordedListFiles,
} from "../../../scripts/glossary-additions.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import {
  gitInNamesCheck,
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { fallowRuns, mutationRun } from "./fallow-runs.ts";
import { namesCheckFixture, put } from "./names-check-fixture.ts";
import { health, plants, suppression } from "./recorded-list-fixtures.ts";

const { emptyRepository } = namesCheckFixture();
const templateRoot = join(import.meta.dir, "../../..");

function landedList(file: string, landed: unknown) {
  const root = emptyRepository();
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
  put(root, file, JSON.stringify(landed));
  git(root, "add", "--", recordedHitsFile, recordedUnusedTermsFile, file);
  git(root, "commit", "--quiet", "-m", "landed");
  return Object.assign(
    (current: unknown) => {
      put(root, file, JSON.stringify(current));
      return recordedAdditionProblems(root, "HEAD", (path) =>
        existsSync(join(root, path))
          ? readFileSync(join(root, path), "utf8")
          : undefined,
      );
    },
    { root },
  );
}

test("every recorded list has a planted addition", () => {
  expect([...recordedListFiles].sort()).toEqual([...plants.keys()].sort());
});

for (const [file, { landed, grown, shrunk, approved }] of plants)
  test(`${file} refuses a planted addition or rise, and passes a shrink and an approved landing`, () => {
    const problemsAfter = landedList(file, landed);
    for (const plant of grown) {
      const refused = problemsAfter(plant);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toStartWith(`${file} `);
      expect(refused[0]).toContain("so this change widens what");
    }
    expect(problemsAfter(landed)).toEqual([]);
    expect(problemsAfter(shrunk)).toEqual([]);
    expect(problemsAfter(approved)).toEqual([]);
  });

test("a list the base revision holds but git cannot read stops the run, not read as absent", () => {
  const file = "names-plain-words.json";
  const problemsAfter = landedList(file, { words: [] });
  const root = problemsAfter.root;
  const blob = git(root, "rev-parse", `HEAD:${file}`);
  rmSync(join(root, ".git/objects", blob.slice(0, 2), blob.slice(2)));
  expect(() => problemsAfter({ words: [] })).toThrow(
    `git cannot read ${file} at `,
  );
});

const eslintSuppressions = "recorded-hits/eslint-suppressions.json";

test("an approval the base revision already holds does not admit a rise, even with spaces around it", () => {
  const file = eslintSuppressions;
  const landed = { "tests/a.test.ts": suppression(2, { approved: "MAG-1" }) };
  expect(
    landedList(
      file,
      landed,
    )({
      "tests/a.test.ts": suppression(3, { approved: " MAG-1 " }),
    }),
  ).toEqual([
    `${file} raises a recorded repository/tests-use-test-folder hit for tests/a.test.ts from 2 to 3, above what HEAD records, so this change widens what lint admits. Repair: remove it (fix the lint error, since eslint --suppress-rule writes the entry); or, if it must stay, make a reviewed change that gives the entry an "approved" field naming the ticket or pull request that agreed it, with its reason.`,
  ]);
});

test("a recorded list in a form its reader does not know is refused, not read as empty", () => {
  const malformed: [string, unknown, unknown][] = [
    [eslintSuppressions, {}, []],
    [eslintSuppressions, {}, { "tests/a.test.ts": ["not-an-object"] }],
    [eslintSuppressions, {}, { "tests/a.test.ts": suppression(-1) }],
    ["recorded-hits/file-size.json", {}, []],
    ["recorded-hits/fallow-health.json", health({}), []],
    ["recorded-hits/fallow-health.json", health({}), health({}, { more: [] })],
    ["recorded-hits/fallow-health.json", health({}), { kind: "health" }],
    ["names-plain-words.json", { words: [] }, { words: [{ word: "a", x: 1 }] }],
    [
      "recorded-hits/flaky-tests.json",
      { tests: [] },
      { tests: [{ package: "a", extra: 1 }] },
    ],
    [
      "recorded-hits/bypass-rows-pending.json",
      { rules: [] },
      { rules: [{ reason: "missing rule" }] },
    ],
    [
      "recorded-hits/bypass-rows-pending.json",
      { rules: [] },
      { rules: [{ rule: "repository/no-comments", reason: "  " }] },
    ],
  ];
  for (const [file, landed, current] of malformed)
    expect(() => landedList(file, landed)(current)).toThrow(`${file} is not `);
});

const listName =
  /(?:(?:^|\/)recorded-hits\/[a-z-]+|(?:recorded-[a-z-]+|plain-words|suppressions|baseline))\.json$/;

let overlay: ReadonlyMap<string, string> = new Map();

function readText(root: string, path: string): string {
  return (
    overlay.get(path) ??
    (existsSync(join(root, path)) && lstatSync(join(root, path)).isFile()
      ? readFileSync(join(root, path), "utf8")
      : "")
  );
}

const generatedSettings = "generated-repository/settings/";
const overlayFallowConfig = "generated-repository/overlay/.fallowrc.json";
function* walk(value: unknown, key = ""): Generator<[string, unknown]> {
  yield [key, value];
  if (typeof value === "object" && value !== null)
    for (const [inner, child] of Object.entries(value))
      if (key !== "rules") yield* walk(child, inner);
}

const templateGuarded = new Set([
  "recorded-hits/fallow-approvals.json",
  ...(fallowRuns.get("package.json")?.[2] ?? "")
    .split(" ")
    .filter(
      (word) =>
        word.startsWith("recorded-hits/") &&
        !word.endsWith("fallow-health.json"),
    ),
]);

const generatedGuarded = new Set([
  "generated-repository/settings/names-plain-words.json",
  "generated-repository/settings/recorded-hits/names-check.json",
  "generated-repository/settings/recorded-hits/prose-vocabulary.json",
  "generated-repository/settings/recorded-hits/unused-terms.json",
  "generated-repository/settings/recorded-hits/file-size.json",
  "generated-repository/settings/recorded-hits/eslint-suppressions.json",
  "generated-repository/overlay/recorded-hits/eslint-suppressions.json",
  "generated-repository/settings/recorded-hits/fallow-approvals.json",
  "generated-repository/settings/recorded-hits/fallow-test-only-exports.json",
  "generated-repository/settings/recorded-hits/in-process-functions.json",
  ...(fallowRuns.get(`${generatedSettings}package.json`)?.[1] ?? "")
    .split(" ")
    .filter((word) => word.endsWith(".json"))
    .map((name) => `${generatedSettings}${name}`),
]);

function fallowRunProblems(paths: readonly string[], root: string): string[] {
  const scripts = paths
    .filter((path) => basename(path) === "package.json")
    .map((path): [string, [string, unknown][]] => [
      path,
      Object.entries(
        (JSON.parse(readText(root, path)) as { scripts?: object }).scripts ??
          {},
      ),
    ]);
  const reachers = new Set(["fallow"]);
  const reaches = (text: unknown) =>
    typeof text === "string" &&
    [...reachers].some((name) =>
      new RegExp(`(?<![\\w:.-])${name}(?![\\w:.-])`).test(text),
    );
  for (let size = 0; size !== reachers.size; ) {
    size = reachers.size;
    for (const [, entries] of scripts)
      for (const [name, text] of entries) if (reaches(text)) reachers.add(name);
  }
  const runs: [string, unknown][] = [
    ...scripts.flatMap(([path, entries]) =>
      entries.map(([, text]): [string, unknown] => [path, text]),
    ),
    ...paths
      .filter((path) => /\.ya?ml$/.test(path))
      .flatMap((path) =>
        [...walk(Bun.YAML.parse(readText(root, path)))].flatMap(
          ([key, value]): [string, unknown][] =>
            key === "run" || key === "FALLOW_CONFIG"
              ? [[path, value ?? key]]
              : [],
        ),
      ),
  ];
  return [
    ...runs.flatMap(([path, text]) =>
      reaches(text) ||
      /\bFALLOW_CONFIG\b|--suppressions-location/.test(String(text))
        ? (fallowRuns.get(path) ?? []).includes(String(text)) ||
          mutationRun(path, String(text))
          ? []
          : [path]
        : [],
    ),
    ...paths.filter(
      (path) =>
        !/\.md$|^tests\/planted-faults\//.test(path) &&
        path !== "tests/template/names-check/recorded-lists.test.ts" &&
        path !== "tests/template/names-check/fallow-runs.ts" &&
        /\bFALLOW_CONFIG\b/.test(readText(root, path)),
    ),
  ];
}

function configProblems(paths: readonly string[], root: string): string[] {
  return [
    ".fallowrc.json",
    `${generatedSettings}.fallowrc.json`,
    overlayFallowConfig,
  ].filter((config) => {
    const folder = config.slice(0, -".fallowrc.json".length);
    return [...walk(JSON.parse(readText(root, config)))].some(
      ([key, value]) =>
        key === "extends" ||
        (/baseline|suppress/i.test(key) &&
          !(
            typeof value === "string" &&
            paths.includes(`${folder}${value}`) &&
            (folder === ""
              ? recordedListFiles.includes(value) || templateGuarded.has(value)
              : generatedGuarded.has(`${folder}${value}`))
          )),
    );
  });
}

function listsIn(paths: readonly string[], settings: string) {
  return new Set([
    ...paths.filter(
      (path) =>
        !path.startsWith("tests/planted-faults/fault-records/") &&
        listName.test(path),
    ),
    `${settings}recorded-hits/eslint-suppressions.json`,
  ]);
}

function unguardedLists(paths: readonly string[], root: string): string[] {
  const generated = listsIn(
    paths.filter((path) => path.startsWith("generated-repository/")),
    generatedSettings,
  );
  const template = listsIn(
    paths.filter((path) => !path.startsWith("generated-repository/")),
    "",
  );
  const guarded = new Set([...recordedListFiles, ...templateGuarded]);
  const fallowConfigs = new Set([
    ".fallowrc.json",
    `${generatedSettings}.fallowrc.json`,
    overlayFallowConfig,
  ]);
  return [
    ...new Set([
      ...fallowRunProblems(paths, root),
      ...configProblems(paths, root),
      ...paths.filter(
        (path) =>
          /(?:^|\/)(?:\.fallowrc\.jsonc?|\.?fallow\.toml)$/.test(path) &&
          !fallowConfigs.has(path),
      ),
      ...[...template].filter((path) => !guarded.has(path)),
      ...[...generated].filter(
        (path) =>
          !(generatedGuarded.has(path) && paths.includes(path)) &&
          (paths.includes(path) ||
            basename(path) !== "eslint-suppressions.json"),
      ),
    ]),
  ].sort();
}

function trackedPaths(): string[] {
  return gitInNamesCheck(templateRoot, ["ls-files", "-z"])
    .stdout.toString()
    .split("\0")
    .filter((path) => path !== "");
}

test("every recorded list in this repository and in a generated repository has a shrink-only guard", () => {
  const tracked = trackedPaths();
  expect(unguardedLists(tracked, templateRoot)).toEqual([]);
  expect(
    unguardedLists(
      [
        ...tracked,
        "tests/template/lint/lint-recorded-hits.json",
        "generated-repository/settings/eslint-suppressions.json",
        ".fallowrc.jsonc",
        "generated-repository/settings/fallow.toml",
      ],
      templateRoot,
    ),
  ).toEqual([
    ".fallowrc.jsonc",
    "generated-repository/settings/eslint-suppressions.json",
    "generated-repository/settings/fallow.toml",
    "tests/template/lint/lint-recorded-hits.json",
  ]);
});

const ciBase = "bun run --silent quality:fallow\n";
const auditScript = "--fail-on-issues --baseline-mode identity";
const dodgedRuns: readonly (readonly [string, string, string])[] = [
  [
    ".github/workflows/ci.yml",
    ciBase,
    "bun run --silent quality:fallow --health-baseline extra-exemptions.json\n",
  ],
  [
    ".github/workflows/ci.yml",
    ciBase,
    "bun run --silent quality:fallow --config extra-fallow.json\n",
  ],
  [
    "generated-repository/overlay/.github/workflows/hosted-check.yml",
    "run: bun run check:static\n",
    "run: bun run check:static -- --health-baseline extra-exemptions.json\n",
  ],
  [
    ".github/workflows/mutation.yml",
    "fallow mutation --changed-since",
    "fallow mutation --health-baseline extra-exemptions.json --changed-since",
  ],
  [
    `${generatedSettings}package.json`,
    auditScript,
    `${auditScript} --health-baseline extra-exemptions.json`,
  ],
  ["package.json", auditScript, `${auditScript} -cextra-fallow.json`],
  [
    "package.json",
    auditScript,
    `${auditScript} --health-baseline extra-exemptions.txt`,
  ],
  [
    "package.json",
    "eslint . --max-warnings 0",
    "eslint . --max-warnings 0 --suppressions-location extra.json",
  ],
  [".fallowrc.json", "", '{"audit":{"healthBaseline":"custom.json"}}'],
  [
    ".fallowrc.json",
    '"audit": {',
    '"coverage": { "baseline": "extra.json" }, "audit": {',
  ],
  [
    overlayFallowConfig,
    '"entry": [',
    '"audit": { "healthBaseline": "extra.json" }, "entry": [',
  ],
];

test("a Fallow run or config that names a list another way is refused", () => {
  const tracked = trackedPaths();
  const refused = dodgedRuns.map(([path, from, to]) => {
    const text = readFileSync(join(templateRoot, path), "utf8");
    overlay = new Map([[path, from === "" ? to : text.replace(from, to)]]);
    return text.includes(from) ? unguardedLists(tracked, templateRoot) : [];
  });
  overlay = new Map();
  expect(refused).toEqual(dodgedRuns.map(([path]) => [path]));
});

test("mutationRun refuses the short config flag -c", () => {
  const path = "generated-repository/hosted-check/mutation.yml";
  const base = 'node_modules/.bin/fallow mutation --changed-since "$base"';
  expect(mutationRun(path, `${base} --format json --quiet`)).toBe(true);
  expect(mutationRun(path, `${base} -cextra-fallow.json`)).toBe(false);
});

test(
  "an unknown recordedLists id in public-surface.json is refused with its name and a Repair",
  () => {
    for (const unknownId of [
      "recorded-hits/unknown-list.json",
      "custom-allowlist.json",
      "recorded-hits/eslint-suppression.json",
    ]) {
      const problemsAfter = landedList(eslintSuppressions, {});
      const root = problemsAfter.root;
      put(
        root,
        publicSurfaceFile,
        JSON.stringify({
          exports: [],
          consumedExports: [],
          importers: [],
          recordedLists: [recordedHitsFile, unknownId],
        }),
      );
      expect(() => problemsAfter({})).toThrow(unknownId);
      expect(() => problemsAfter({})).toThrow("Repair:");
    }
  },
  processWatchdog(2),
);

test(
  "dropping a list from recordedLists and widening it in the same change is refused",
  () => {
    const cases: readonly [string, unknown, unknown][] = [
      [eslintSuppressions, {}, { "tests/a.test.ts": suppression(1) }],
      [
        "names-plain-words.json",
        { words: [] },
        { words: [{ word: "extra", reason: "r" }] },
      ],
    ];
    for (const [file, landed, widened] of cases) {
      const problemsAfter = landedList(file, landed);
      const root = problemsAfter.root;
      put(
        root,
        publicSurfaceFile,
        JSON.stringify({
          exports: [],
          consumedExports: [],
          importers: [],
          recordedLists: [recordedHitsFile, file],
        }),
      );
      git(root, "add", "--", publicSurfaceFile);
      git(root, "commit", "--quiet", "-m", "select recorded lists");
      put(
        root,
        publicSurfaceFile,
        JSON.stringify({
          exports: [],
          consumedExports: [],
          importers: [],
          recordedLists: [recordedHitsFile],
        }),
      );
      const refused = problemsAfter(widened);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toStartWith(`${file} `);
      expect(refused[0]).toContain("so this change widens what");
    }
  },
  processWatchdog(2),
);

const generatedSettingsRoot = join(templateRoot, generatedSettings);
const guardedByHostedGrowthStep = "recorded-hits/fallow-health.json";
const generatedShippedLists = readdirSync(
  join(generatedSettingsRoot, "recorded-hits"),
)
  .map((name) => `recorded-hits/${name}`)
  .filter(
    (file) =>
      recordedListFiles.includes(file) && file !== guardedByHostedGrowthStep,
  );

test.each(generatedShippedLists)(
  "the generated repository's recordedLists still refuses a rise in %s",
  (file) => {
    const plant = plants.get(file);
    if (plant === undefined) throw new Error(`${file} has no planted addition`);
    const problemsAfter = landedList(file, plant.landed);
    const root = problemsAfter.root;
    put(
      root,
      publicSurfaceFile,
      readFileSync(join(generatedSettingsRoot, publicSurfaceFile), "utf8"),
    );
    git(root, "add", "--", publicSurfaceFile);
    git(root, "commit", "--quiet", "-m", "generated recorded lists");
    for (const grown of plant.grown) {
      const refused = problemsAfter(grown);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toStartWith(`${file} `);
      expect(refused[0]).toContain("so this change widens what");
    }
  },
);
