---
"bun-typescript-template": minor
---

Reduced Hosted check Actions minute usage in the template and every generated repository. Both `.github/workflows/ci.yml` and `generated-repository/hosted-check/ci.yml` now declare a top-level `concurrency` block (`group: ${{ github.workflow }}-${{ github.head_ref || github.run_id }}`, `cancel-in-progress: true`) so a new push to a pull request cancels that pull request's older run while pushes to the default branch are never cancelled. Every job in the template's `.github/workflows/ci.yml` now has a `timeout-minutes` bound sized from recent run times (`check: 10`, `test: 25`, `commits: 10`, alongside existing `fault-replay: 30` and `upgrade-gate: 10`). In generated repositories, `jobs.check` now guards scheduled nightly runs behind `github.event_name != 'schedule' || vars.ENABLE_NIGHTLY == 'true'` so private repositories do not spend Actions minutes on unattended nightlies by default, and `README.md` documents the one-step opt-in. The template's own nightly workflows still run.

Action: Run the Template upgrade to pick up the updated `.github/workflows/ci.yml`. If you want scheduled nightly runs enabled in a generated repository, set the repository Actions variable `ENABLE_NIGHTLY` to `true` (`gh variable set ENABLE_NIGHTLY --body true`).
