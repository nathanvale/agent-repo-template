---
"bun-typescript-template": minor
---

The test preload (`tests/support/test-run-folder.ts`, and `packages/test-support/src/test-run-folder.ts` in a Workspace repository) now registers an `afterAll` guard that waits 1000 ms after each test file finishes and then throws a refusal naming the exit code and a repair if `process.exitCode` is set to anything other than 0. Previously, `bun test --parallel=2` hid errors thrown after a file's last test ended (including late timer throws, late promise rejections, child process `onExit` throws, late errors in a file's own `afterAll`, and late errors in the last file) as well as tests that left `process.exitCode` non-zero.

Cost: this wait adds 1000 ms per test file (divided across parallel workers; roughly +71 s per shard on the template's hosted suite).

Still not caught:

- An error that lands more than 1000 ms after its file's last test and hooks.
- Work a test leaves running after its worker process exits.
- A test that sets `process.exitCode` and then clears it.

Action: Run Template upgrade to take the updated `tests/support/test-run-folder.ts` (or `packages/test-support/src/test-run-folder.ts` in a Workspace repository). Fix any test that throws after it ends or leaves `process.exitCode` non-zero.
