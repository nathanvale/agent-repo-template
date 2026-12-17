# Test counts refusals

`check:test-counts` checks that test counts do not shrink unexpectedly on a branch.

When it cannot read the base revision or Git state, fetch the base with `git fetch origin main` or pass `BASE=<commit>` that this clone holds, then run `bun run check:test-counts` again from the repository root.
