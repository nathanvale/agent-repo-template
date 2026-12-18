# Changesets gate refusals

`check:changesets` checks that changes to Gated paths carry a Changeset.

When it cannot read the base revision or Git state, fetch the base with `git fetch origin main` or pass `BASE=<commit>` that this clone holds, then run `bun run check:changesets` again from the repository root.
