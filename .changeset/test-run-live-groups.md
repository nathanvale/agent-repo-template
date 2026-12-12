---
"bun-typescript-template": minor
---

The Process runner, `scripts/process-runner.ts`, now keeps a record of every detached process group it started that is still live, and `stopLiveGroups(graceMilliseconds)` stops each one: group `SIGTERM`, a grace, then group `SIGKILL`. The test preload, `tests/support/test-run-folder.ts`, calls it from an `afterAll` when each test file ends, before it stops `bun test` once the runner is gone, and on `SIGINT`, `SIGTERM` or `SIGHUP`, so a group a failed or timed-out test still holds no longer outlives the run. The Test run's whole-run limit now sends `SIGTERM` to `bun test`'s group, waits a grace, then sends `SIGKILL`; `TestRunOptions.graceMilliseconds` sets that grace (2 s by default). In a Workspace the preload and tests share the copy in `packages/test-support/src/process-runner.ts`, and `@repo/test-support` exports `startChild` and `stopLiveGroups`.

Action: Start a test's detached child with `startChild` from `scripts/process-runner.ts` (in a Workspace, from `@repo/test-support`) so the run stops its group; a repository that kept its own list of template-owned spawns, such as Wiki Core's `templateOwnedSpawnEntries`, can drop `tests/support/git-fixture.ts` from it after this Template upgrade.
