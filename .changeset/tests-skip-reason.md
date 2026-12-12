---
"bun-typescript-template": minor
---

A new lint rule, `tests-skip-reason`, shipped in `config/test-rules.mjs`, refuses a `test.skip`, `test.skipIf`, `test.todo`, `test.todoIf`, `describe.skip` or `describe.skipIf` whose title does not end with `[skip: <reason>]`, on every machine, whether or not the skip condition holds. A reason on a skipped describe covers the tests inside it. The Test run lists each skipped test with that reason.

Action: A repository with a skip or todo whose title gives no reason turns red on its next Template upgrade until each title ends with `[skip: <reason>]`; bun run lint names each one.
