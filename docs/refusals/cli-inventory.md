# CLI inventory refusals

`bun run admit:cli` (and `src/cli-inventory/cli-inventory.ts`) verifies that the repository exposes exactly one application CLI entry point.

Pass the path of a readable repository root, or run `bun run admit:cli` from the repository root.
