---
"bun-typescript-template": patch
---

A generated repository's `src/cli.ts`, `scripts/check-commit-labels.ts` and `scripts/check-gated-paths.ts` now run their command only when run, never when imported (`import.meta.main`), and shipped tests prove it: `tests/entry-files.test.ts` for the two scripts (`packages/repository-checks/tests/entry-files.test.ts` in a Workspace repository) and a new bootstrap's `tests/cli.test.ts` for `src/cli.ts`. The `src/cli.ts` case sits in the repository's own `tests/cli.test.ts`, so an upgraded repository whose `src/cli.ts` has no gate yet keeps a green check. A repository that added the same `if (import.meta.main)` gate by hand keeps its copies on the next Template upgrade; one whose gate differs gets a named conflict on that script. `src/cli.ts` is the repository's own copy, so the upgrade reports the template's change to it and never overwrites it.

Action: add `if (import.meta.main)` before the last line of `src/cli.ts` (the call to `runProcess`) by hand, since the upgrade does not change it.
