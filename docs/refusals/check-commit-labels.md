# Commit label gate refusals

`check:commit-labels` verifies that commits and pull request titles labelled `test:` touch test paths only.

## Test label non-test paths

A commit or pull request title uses the `test` label while changing paths outside test folders (`tests/`, `test/`, `__tests__/`, `fixtures/`, `test-support/`) and outside `*.test.*` or `*.spec.*` files.

Reword the commit subject or pull request title to the type that matches the change (for example `fix:`, `feat:`, or `refactor:`), or move the non-test paths into their own commit, then run `bun run check:commit-labels` again.
