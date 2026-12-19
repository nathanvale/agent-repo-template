# Test counts refusals

`check:test-counts` checks that test counts do not shrink unexpectedly on a branch.

When it cannot read the base revision or Git state, fetch the base with `git fetch origin main` or pass `BASE=<commit>` that this clone holds, then run `bun run check:test-counts` again from the repository root.

## A changed test file runs fewer tests than main

State each removal in this pull request's changeset as a line `Tests removed: <path> <count>: <reason>`. Only the statement lines this pull request adds count, net of the statement lines it removes: editing, moving or renaming an older statement adds nothing, and deleting an older changeset takes its statements away.

## A changed test file is uncounted at head

The branch's own test reports hold no count for a test file it changes. Run the tests of every package the branch changes with their JUnit reports (`CI=true bun run test`), then run `bun run check:test-counts` again. If the file no longer holds tests, rename it to a name without `.test` or `.spec`.
