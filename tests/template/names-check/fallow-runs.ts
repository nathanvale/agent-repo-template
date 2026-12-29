const generatedSettings = "generated-repository/settings/";

const generatedHostedCheckRuns: readonly string[] = [
  "bun run check:static",
  'if [ -z "${BASE:-}" ] || ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then\n  if [ "${EVENT_NAME:-}" != "pull_request" ]; then\n    echo "::notice::Skipping Fallow recorded-hits growth check: no earlier commit to compare (${BASE:-empty})."\n    exit 0\n  fi\n  echo "::error::Fallow recorded-hits growth check cannot run: base commit \'${BASE:-empty}\' is missing from this checkout. Repair: check out with fetch-depth: 0, then rerun the job."\n  exit 1\nfi\nbun run check:branch\n',
  'mkdir -p "$MAIN_TEST_RESULTS"\nrun_id=$(gh run list --workflow "$WORKFLOW" --commit "$BASE" --event push --limit 10 --json databaseId,status --jq \'[.[] | select(.status == "completed")][0].databaseId // empty\')\nif [ -z "$run_id" ]; then\n  echo "::error::No finished push run of this workflow exists for base commit ${BASE}, so main\'s test counts are unknown; they are never read as zero. Repair: if main\'s Hosted check for ${BASE} is still going, wait for it and rerun this job; if this pull request\'s base is not main, retarget it to main."\n  exit 1\nfi\nif ! gh run download "$run_id" --name test-results --dir "$MAIN_TEST_RESULTS"; then\n  echo "::warning::Run ${run_id} for main at ${BASE} has no test-results artifact (a run that failed before its tests uploads none); reading the newest earlier main run that has one."\n  searched=0\n  oldest=none\n  counted=""\n  for candidate in $(gh run list --workflow "$WORKFLOW" --branch main --event push --status completed --limit 1000 --json databaseId,headSha --jq \'.[] | "\\(.databaseId):\\(.headSha)"\'); do\n    searched=$((searched + 1))\n    oldest="run ${candidate%%:*} at ${candidate#*:}"\n    earlier_run=${candidate%%:*}\n    earlier_sha=${candidate#*:}\n    git merge-base --is-ancestor "$earlier_sha" "$BASE" 2>/dev/null || continue\n    rm -rf "$MAIN_TEST_RESULTS"\n    mkdir -p "$MAIN_TEST_RESULTS"\n    if gh run download "$earlier_run" --name test-results --dir "$MAIN_TEST_RESULTS"; then\n      echo "::notice::Main\'s test counts come from ${earlier_sha} (run ${earlier_run}), the newest main commit before ${BASE} with a test-results artifact; test files main changed after it are not compared."\n      export MAIN_COUNTS_COMMIT="$earlier_sha"\n      counted=yes\n      break\n    fi\n  done\n  if [ -z "$counted" ]; then\n    echo "::warning::Searched the ${searched} newest finished main push runs (at most 1000; the oldest is ${oldest}) and none before ${BASE} has a test-results artifact, so main\'s test counts stay unknown and check:test-counts refuses them."\n  fi\nfi\nbun run check:test-counts\n',
];

export const fallowRuns = new Map<string, readonly string[]>([
  [
    "package.json",
    [
      "bun run check:file-size && bun run check:toolchain && bun run lint && bun run lint:md && bun run format:check && bun run typecheck && turbo boundaries && bun run --silent quality:fallow && bun run --silent quality:fallow:test-only-exports && bun run --silent quality:fallow:prune-check && bun run --silent quality:fallow:gate",
      "bun run check:static && bun run tasks build test",
      "node_modules/.bin/fallow --format json --quiet --fail-on-issues --baseline-mode identity --baseline recorded-hits/fallow-dead-code.json --dupes-baseline recorded-hits/fallow-duplicates.json --health-baseline recorded-hits/fallow-health.json",
      "node_modules/.bin/fallow baselines prune --check --format json --quiet",
      "node_modules/.bin/fallow --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-dead-code.json && node_modules/.bin/fallow dupes --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-duplicates.json && node_modules/.bin/fallow health --report-only --complexity --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-health.json && bun --no-install generated-repository/scripts/check-test-only-exports.ts --record && biome format --write recorded-hits",
      "bun src/cli.ts commits check",
      "bun src/cli.ts cli-inventory check",
      "eslint . --max-warnings 0 --concurrency 2 --suppressions-location recorded-hits/eslint-suppressions.json -f ./config/agent-lint-format.mjs",
      "rumdl check --fail-on warning -q .",
      "rumdl check --fix --unfixable MD040 .",
    ],
  ],
  [
    `${generatedSettings}package.json`,
    [
      "bun run check:standards-block && bun run check:file-size && bun run check:toolchain && bun run check:bundles && bun run lint && bun run lint:md && bun run format:check && bun run typecheck && turbo boundaries && bun run --silent quality:fallow:check && bun run --silent quality:fallow:test-only-exports && bun run --silent quality:fallow:prune-check && bun run --silent quality:fallow:gate",
      "node_modules/.bin/fallow --format json --quiet --type-aware --type-aware-require complete --fail-on-issues --baseline-mode identity --baseline recorded-hits/fallow-dead-code.json --dupes-baseline recorded-hits/fallow-duplicates.json --health-baseline recorded-hits/fallow-health.json",
      "bun run check:static && bun run --silent check:skip-branch-gates && turbo run build test --output-logs=errors-only && bun run --silent check:skip-branch-gates --notice",
      "node_modules/.bin/fallow --format json --quiet --type-aware --type-aware-require complete --save-baseline recorded-hits/fallow-dead-code.json && node_modules/.bin/fallow dupes --format json --quiet --save-baseline recorded-hits/fallow-duplicates.json && node_modules/.bin/fallow health --report-only --complexity --format json --quiet --baseline-mode identity --save-baseline recorded-hits/fallow-health.json && bun --no-install scripts/check-test-only-exports.ts --record && biome format --write recorded-hits",
      "node_modules/.bin/fallow baselines prune --check --format json --quiet",
      "BRANCH_GATES=required bun run check",
      '( [ "${EVENT_NAME:-pull_request}" = "push" ] || bun run check:changesets ) && bun run check:recorded-health-sizes -- --base "${BASE:-origin/main}" && bun run check:names --against "${BASE:-origin/main}" && ( [ "${EVENT_NAME:-pull_request}" = "push" ] || bun run check:commit-labels ) && ( [ "${EVENT_NAME:-pull_request}" = "push" ] || bun run check:template-owned-paths )',
      "eslint . --max-warnings 0 --concurrency off --suppressions-location recorded-hits/eslint-suppressions.json -f ./config/agent-lint-format.mjs",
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
      'if [ -z "${BASE:-}" ] || ! git cat-file -e "${BASE}^{commit}" 2>/dev/null; then\n  if [ "${EVENT_NAME:-}" != "pull_request" ]; then\n    echo "::notice::Skipping Fallow recorded-hits growth check: no earlier commit to compare (${BASE:-empty})."\n    exit 0\n  fi\n  echo "::error::Fallow recorded-hits growth check cannot run: base commit \'${BASE:-empty}\' is missing from this checkout. Repair: check out with fetch-depth: 0, then rerun the job."\n  exit 1\nfi\nbun run check:recorded-health-sizes -- --base "$BASE"\n',
    ],
  ],
  [".github/workflows/macos-nightly.yml", ["bun run check:static"]],
  [
    ".github/workflows/latest-bun-check.yml",
    [
      'latest_bun=$(mise exec bun@latest -- bun --no-env-file --version)\necho "Latest Bun: ${latest_bun}"\nif ! mise exec bun@latest -- bun --no-env-file run check:static; then\n  echo "D17: Latest Bun check failed under Bun ${latest_bun} at step latest-check. Repair: run mise exec bun@${latest_bun} -- bun run check:static locally and fix the incompatibility before moving the Bun pin." >&2\n  exit 1\nfi\n',
    ],
  ],
  ["generated-repository/hosted-check/ci.yml", generatedHostedCheckRuns],
  [
    "generated-repository/overlay/.github/workflows/hosted-check.yml",
    generatedHostedCheckRuns,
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
