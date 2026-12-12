---
"bun-typescript-template": minor
---

A generated repository's Hosted check now refuses a pull request whose changed or deleted test files run fewer tests than they did on main. A new step downloads the `test-results` artifact of main's Hosted check run at the pull request's base commit and runs `bun run check:test-counts` (`scripts/check-test-counts.ts`), which sums each file's running tests (skipped and todo tests do not count) from main's JUnit reports and from the pull request's own, compares only the files the pull request changed, renamed or deleted, and names each file that lost tests. A Workspace pull request that tests only the packages it affects passes, since unchanged files are never compared. When main's reports are missing, expired or unreadable, or no finished push run exists for the base commit (main's run is still going, or the pull request's base is not main), the check refuses with a Repair line; a missing count is never read as zero. Run locally, it reads the pull request's own reports from a `CI=true bun run test` run. The workflow gains `actions: read` to download the artifact.

Action: a pull request that removes tests must state them in its changeset, one line per file: `Tests removed: <path> <count>: <reason>`. If main's latest Hosted check run has no `test-results` artifact, rerun it on main before merging.
