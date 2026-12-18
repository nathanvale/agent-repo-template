# Test run refusals

`scripts/test-run.ts` (and `packages/test-support/src/test-run.ts`) runs the repository's test suites inside a Test run folder with Bounded wait limits.

When it exits with an uncaught error, rerun the test command from the repository root; if the same error returns, run `bun run check:toolchain` and apply the repair it names.
