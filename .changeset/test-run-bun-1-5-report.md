---
"bun-typescript-template": patch
---

The test run still refuses a test file that holds no test under Bun 1.5.0. From that version Bun's JUnit report lists such a file with 0 tests, where Bun 1.4.5 left it out, so the test run counted it as a file that ran and passed. The test run now counts only the files the report lists with at least one test.

Action: Nothing to do by hand. The Bun pin does not move; the changed file is `tests/support/test-run-report.ts` (`packages/test-support/src/test-run-report.ts` in a Workspace repository).
