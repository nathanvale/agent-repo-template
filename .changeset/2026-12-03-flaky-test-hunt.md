---
"bun-typescript-template": minor
---

Added `tests flaky` and `tests flaky record` to the template's front door (`src/cli.ts`), adapted from skills for a single package. `tests flaky` reruns the repository's tests three times in random order with a JUnit report under a private test-run folder and lists any test whose results disagree, treating an empty or truncated JUnit report as a run failure rather than no flaky tests. `tests flaky record` writes `recorded-hits/flaky-tests.json` through the front door's state home (`TEMPLATE_STATE_HOME`), refusing new entries without `--reason` and dropping healed entries. Added `.github/workflows/flaky-tests.yml` for the nightly reporting-only hunt, and added `recorded-hits/flaky-tests.json` to the Recorded lists guard so the Hosted check refuses pull requests that add an entry. Generated repositories are unchanged: no action.
