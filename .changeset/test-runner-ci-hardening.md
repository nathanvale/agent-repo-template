---
"bun-typescript-template": patch
---

Reconcile JUnit testcase and testsuite counts and bound stderr relay cancellation in `test-run-report.ts` (with overlay parity enforced), make `quiet-test-output.ts` safe across `test.concurrent`, timed-out `afterEach` hooks, and `beforeEach` failures, harden `process-runner.ts` timers, stream limits, UTF-8 trimming, PID group guards, and `incompleteStreams` reporting, isolate fork PR workflow concurrency groups by repository and PR number, and fail with a `Repair:` message on timeouts in generated `entry-files.test.ts`.
