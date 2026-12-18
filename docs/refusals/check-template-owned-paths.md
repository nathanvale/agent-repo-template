# Template-owned paths refusals

`check:template-owned-paths` checks that a generated repository does not hand-edit paths owned by the template.

When it cannot read the base revision or Git state, fetch the base with `git fetch origin main` or pass `BASE=<commit>` that this clone holds, then run `bun run check:template-owned-paths` again from the repository root.
