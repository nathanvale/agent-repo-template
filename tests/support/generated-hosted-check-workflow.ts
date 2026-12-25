export const GENERATED_WORKFLOW = `name: Hosted check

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
  cancel-in-progress: \${{ github.event.action != 'edited' }}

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
      - id: commits
        if: github.event_name == 'pull_request'
        run: echo "results=result-check-$(date -u +%G-%V)-$(git log -1 --format=%P)-" >> "$GITHUB_OUTPUT"
      - id: earlier
        if: github.event_name == 'pull_request' && github.run_attempt == 1
        uses: actions/cache/restore@v4
      - if: github.event_name == 'pull_request' && !endsWith(steps.earlier.outputs.cache-matched-key, '-success')
        uses: actions/cache/save@v4
      - id: mise-install
        uses: jdx/mise-action@v5
        with:
          version: "2026.12.4"
          cache: false
      - name: Report mise lock mismatch (D15)
        if: failure() && steps.mise-install.outcome == 'failure'
        run: |
          echo "D15: mise setup failed. Check the mise-install step output above; if mise.lock is out of date, run: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2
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
        if: \${{ !endsWith(steps.earlier.outputs.cache-matched-key, '-success') }}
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
        if: github.event_name == 'pull_request' && !endsWith(steps.earlier.outputs.cache-matched-key, '-success')
        env:
          GH_TOKEN: \${{ github.token }}
          BASE: \${{ github.event.pull_request.base.sha }}
        run: |
          gh run download "$(gh run list --commit "$BASE" --limit 1 --json databaseId --jq '.[0].databaseId')" --name test-results
          bun run check:test-counts
      - name: Check that changed source files run in-process
        if: github.event_name == 'pull_request' && !endsWith(steps.earlier.outputs.cache-matched-key, '-success')
        env:
          BASE: \${{ github.event.pull_request.base.sha }}
        run: bun run check:in-process-functions
      - if: always() && steps.commits.outputs.results != '' && !endsWith(steps.earlier.outputs.cache-matched-key, '-success')
        uses: actions/cache/save@v4
      - name: Save the Turborepo task cache from main only
        if: github.ref == 'refs/heads/main' && github.event_name != 'pull_request'
        uses: actions/cache/save@v4
        with:
          path: .turbo/cache
          key: hosted-\${{ runner.os }}-\${{ hashFiles('bun.lock') }}-\${{ github.run_id }}
`;
