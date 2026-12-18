---
"bun-typescript-template": patch
---

Fixed the Hosted check step "Check that no changed test file lost tests against main" blocking every pull request, including the one that repairs main, when main's run failed before its tests and so uploaded no test-results artifact. The step now reads the newest earlier main run whose commit comes before the base and has that artifact, and its notice names that commit. A test file main changed after that commit has no trustworthy count, so it is not compared: the check names each such file, the earlier commit and the base. Every other changed test file is compared against the earlier counts. Once main runs green again, every file is compared. With no earlier run either, the count check still refuses, as before.

Action: none. The next Template upgrade rewrites the step in `.github/workflows/`.
