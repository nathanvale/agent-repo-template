---
"bun-typescript-template": minor
---

The Test run now fails a run that stopped before its end. A test or the code under test that calls `process.exit(0)` makes `bun test` exit 0 with later tests unrun; the Test run used to pass it. It now always has `bun test` write a JUnit report (into the Test run folder, or the caller's own `--reporter-outfile`, such as the Hosted check's `.test-results/junit.xml`), and after a 0 exit it fails when that report is missing, incomplete, counts no test or counts a failure. The Hosted check's JUnit upload now fails, not warns, when a test job wrote no report; a Workspace repository's upload still only warns, since `turbo run test --affected` can select no package, so no report is written, and each package's Test run guards itself.

Action: Generated repositories get the guard on their next Template upgrade. A repository whose tests call `process.exit` turns red until it removes the call: run `bun run test` and read the message, then search the tests and the code they run for `process.exit` (or run each test file alone with `bun test <file>`; the one that prints no summary holds the call), and set `process.exitCode` or inject the exit instead.
