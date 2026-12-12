---
"bun-typescript-template": minor
---

The Test run now reads its JUnit report through a shared module, `tests/support/test-run-report.ts` (in a Workspace, `packages/test-support/src/test-run-report.ts`), and refuses a run that exits 0 while a test file ran no test: it compares Bun's own count of files it ran with the files the report lists, and names each empty file the caller gave by path. A run whose bun test summary line is missing is refused too. After its totals the run lists every skipped and todo test with its file and its `[skip: <reason>]` reason.

Action: A repository with an empty test file, or one whose only describe registers no test, turns red on its next Template upgrade until each such file gains a test or is deleted; run bun test on the file to check it.
