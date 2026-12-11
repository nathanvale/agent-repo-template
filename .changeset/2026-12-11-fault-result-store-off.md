---
"bun-typescript-template": patch
---

The test runner (`scripts/test-run.ts`) and the `bunfig.toml` test preload (`tests/support/test-run-folder.ts`) now set `FAULT_RESULT_STORE=off`, so no test, and no child a test starts, reads or writes the template's Fault result store. A generated repository has no Fault replay, so nothing in it reads the variable; the change keeps its copies of these two files the same as the template's.

Action: Run Template upgrade to take the updated `scripts/test-run.ts` and `tests/support/test-run-folder.ts` (in a Workspace repository, `packages/test-support/src/test-run.ts` and `packages/test-support/src/test-run-folder.ts`). No other change is needed.
