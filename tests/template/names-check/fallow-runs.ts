const generatedSettings = "generated-repository/settings/";

export const fallowRuns = new Map<string, readonly string[]>([
  [
    "package.json",
    [
      "bun run check:file-size && bun run check:toolchain && bun run lint && bun run lint:md && bun run format:check && bun run typecheck && turbo boundaries && bun run --silent quality:fallow && bun run --silent quality:fallow:prune-check && bun run --silent quality:fallow:gate",
      "bun run check:static && bun run tasks build test",
      "node_modules/.bin/fallow --format json --quiet --fail-on-issues --baseline-mode identity --baseline recorded-hits/fallow-dead-code.json --dupes-baseline recorded-hits/fallow-duplicates.json --health-baseline recorded-hits/fallow-health.json",
      "node_modules/.bin/fallow baselines prune --check --format json --quiet",
      "node_modules/.bin/fallow --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-dead-code.json && node_modules/.bin/fallow dupes --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-duplicates.json && node_modules/.bin/fallow health --report-only --complexity --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-health.json && biome format --write recorded-hits",
      "bun src/cli.ts commits check",
      "bun src/cli.ts cli-inventory check",
      "eslint . --max-warnings 0 --concurrency auto --suppressions-location recorded-hits/eslint-suppressions.json -f ./config/agent-lint-format.mjs",
      "rumdl check --fail-on warning -q .",
      "rumdl check --fix --unfixable MD040 .",
    ],
  ],
  [
    `${generatedSettings}package.json`,
    [
      "bun run check:standards-block && bun run check:file-size && bun run check:toolchain && bun run check:bundles && bun run lint && bun run lint:md && bun run format:check && bun run typecheck && turbo boundaries && bun run --silent quality:fallow && bun run --silent quality:fallow:prune-check && bun run --silent quality:fallow:gate",
      "node_modules/.bin/fallow --format json --quiet --type-aware --type-aware-require complete --fail-on-issues --baseline-mode identity --baseline recorded-hits/fallow-dead-code.json --dupes-baseline recorded-hits/fallow-duplicates.json --health-baseline recorded-hits/fallow-health.json",
      "bun run check:static && turbo run build test --output-logs=errors-only",
      "node_modules/.bin/fallow --format json --quiet --type-aware --type-aware-require complete --save-baseline recorded-hits/fallow-dead-code.json && node_modules/.bin/fallow dupes --format json --quiet --save-baseline recorded-hits/fallow-duplicates.json && node_modules/.bin/fallow health --report-only --complexity --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-health.json && biome format --write recorded-hits",
      "node_modules/.bin/fallow baselines prune --check --format json --quiet",
      "bun run check && bun run check:branch",
      '( [ "${EVENT_NAME:-pull_request}" = "push" ] || bun run check:changesets ) && bun run --silent quality:fallow -- --fail-on-baseline-growth --baseline-base "${BASE:-origin/main}" && bun run check:recorded-health-sizes -- --base "${BASE:-origin/main}" && bun run check:names --against "${BASE:-origin/main}" && ( [ "${EVENT_NAME:-pull_request}" = "push" ] || bun run check:commit-labels )',
      "eslint . --max-warnings 0 --concurrency auto --suppressions-location recorded-hits/eslint-suppressions.json -f ./config/agent-lint-format.mjs",
      "rumdl check --fail-on warning -q .",
      "rumdl check --fix --unfixable MD040 .",
    ],
  ],
  [
    ".github/workflows/ci.yml",
    [
      "bun run --silent quality:fallow",
      "bun run --silent quality:fallow:prune-check",
      "bun run lint:md",
      'if [ -z "${BASE:-}" ] || ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then\n  if [ "${EVENT_NAME:-}" != "pull_request" ]; then\n    echo "::notice::Skipping Fallow recorded-hits growth check: no earlier commit to compare (${BASE:-empty})."\n    exit 0\n  fi\n  echo "::error::Fallow recorded-hits growth check cannot run: base commit \'${BASE:-empty}\' is missing from this checkout. Repair: check out with fetch-depth: 0, then rerun the job."\n  exit 1\nfi\nbun run --silent quality:fallow -- --fail-on-baseline-growth --baseline-base "$BASE"\nbun run check:recorded-health-sizes -- --base "$BASE"\n',
    ],
  ],
  [".github/workflows/macos-nightly.yml", ["bun run check"]],
  [
    "generated-repository/hosted-check/ci.yml",
    [
      "bun run check:static",
      'if [ -z "${BASE:-}" ] || ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then\n  if [ "${EVENT_NAME:-}" != "pull_request" ]; then\n    echo "::notice::Skipping Fallow recorded-hits growth check: no earlier commit to compare (${BASE:-empty})."\n    exit 0\n  fi\n  echo "::error::Fallow recorded-hits growth check cannot run: base commit \'${BASE:-empty}\' is missing from this checkout. Repair: check out with fetch-depth: 0, then rerun the job."\n  exit 1\nfi\nbun run check:branch\n',
    ],
  ],
]);

export function mutationRun(path: string, text: string): boolean {
  return (
    path.endsWith("mutation.yml") &&
    text.includes("fallow mutation --changed-since") &&
    !/baseline|FALLOW_CONFIG|--config|(^|\s)-c|--suppressions-location/.test(
      text,
    )
  );
}
