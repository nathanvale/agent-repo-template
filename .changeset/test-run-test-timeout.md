---
"bun-typescript-template": minor
---

The Test run, `scripts/test-run.ts`, now reads a repository's per-test timeout from `testRun.testTimeoutMilliseconds` in `package.json` (in a Workspace, the `package.json` of the package it runs in) and passes it to `bun test` as `--timeout=<milliseconds>`. A `--timeout` the caller passes wins over the setting, a repository that sets nothing keeps Bun's own default, and a value that is not a whole number above 0 is refused before `bun test` starts, with its Repair. To keep `scripts/test-run.ts` under the 500-line file limit, the JUnit report refusals, the `--reporter-outfile` reader and `hostedCheckReportArgs` with `hostedCheckTestResultsFolder` moved into `tests/support/test-run-report.ts` (in a Workspace, `packages/test-support/src/test-run-report.ts`); import those two from there.

Action: A repository that wraps the `bun test` arguments in `scripts/test-run.ts` for a per-test timeout (such as Wiki Core's `withTestTimeout` from `scripts/test-timeout.ts`) takes the template's `scripts/test-run.ts` back unchanged and sets `"testRun": { "testTimeoutMilliseconds": 15000 }` in `package.json` instead; keep any constants its own tests import from `scripts/test-timeout.ts`.
