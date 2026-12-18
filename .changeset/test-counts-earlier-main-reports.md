---
"bun-typescript-template": patch
---

Fixed the Hosted check step "Check that no changed test file lost tests against main" blocking every pull request, including the one that repairs main, when main's run failed before its tests and so uploaded no test-results artifact. The step now reads the newest earlier main run whose commit comes before the base and has that artifact, and its notice names that commit. With no such run, the count check still refuses, as before.

Action: none. The next Template upgrade rewrites the step in `.github/workflows/`.
