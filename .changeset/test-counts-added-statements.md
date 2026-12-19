---
"bun-typescript-template": patch
---

Fixed the Hosted check step "Check that no changed test file lost tests against main" passing a drop it should refuse: it read every "Tests removed:" line in each changeset the pull request touched, so editing an old changeset counted that changeset's past statements again and could cover a new drop. The step now counts each file's statements net of the statement lines the pull request removes, so editing, moving or renaming an old statement adds nothing, and deleting an old changeset never lowers another file's count below zero. A changed test file that the branch's own test reports do not count (for example a package the run skipped) was read as zero tests and reported as every test removed; it is now refused as uncounted at head, with a Repair to run that package's tests with their JUnit reports, or to rename a file that no longer holds tests.

Action: none. The next Template upgrade rewrites `scripts/check-test-counts.ts`.
