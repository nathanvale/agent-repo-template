---
"bun-typescript-template": patch
---

The test runner (`scripts/test-run.ts`) and the `bunfig.toml` test preload (`tests/support/test-run-folder.ts`) now set `FAULT_RESULT_STORE=off`. A test run through the runner, and every child its tests start, sees `off`; under plain `bun test`, the preload's `off` reaches children started with an explicit `env`, because Bun 1.4.5's `Bun.spawn` with no `env` passes the start-up environment. A generated repository has no Fault replay, so nothing in it reads the variable; the change keeps its copies of these two files the same as the template's.

Action: Run Template upgrade to take the updated `scripts/test-run.ts` and `tests/support/test-run-folder.ts` (in a Workspace repository, `packages/test-support/src/test-run.ts` and `packages/test-support/src/test-run-folder.ts`). No other change is needed.
