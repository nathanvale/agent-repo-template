---
"bun-typescript-template": patch
---

Harden three fail-open boundaries in generated repositories:

- `scripts/check-template-owned-paths.ts` now refuses any non-string `templateOwnedPaths` entry in `public-surface.json` (at head or the merge base) with the offending path, value type, and a Repair line instead of silently dropping it as unowned.
- `scripts/check-fallow-gate.ts` now fails closed on a missing or out-of-repo `GIT_INDEX_FILE` and on a `git write-tree` failure (such as an unmerged index) with a Repair line instead of falling back to `HEAD` or the default index, resolves the staged tree once, and strips `GIT_PREFIX`, `GIT_SUPER_PREFIX`, and `GIT_QUARANTINE_PATH`.
- `tests/support/git-fixture.ts` (in both single-package and Workspace layouts, via `scripts/git-environment.ts` and `@repo/test-support`) now uses `gitEnvironment(process.env)` so every fixture Git call runs with `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_LAZY_FETCH=1`, `GIT_TERMINAL_PROMPT=0`, and `GIT_NO_REPLACE_OBJECTS=1`.
