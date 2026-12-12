---
"bun-typescript-template": patch
---

A generated repository's `src/cli.ts`, `scripts/check-commit-labels.ts` and `scripts/check-gated-paths.ts` now run their command only when run, never when imported (`import.meta.main`), and the shipped `tests/entry-files.test.ts` (`packages/repository-checks/tests/entry-files.test.ts` in a Workspace repository) proves it. A repository that added the same `if (import.meta.main)` gate by hand keeps its copies on the next Template upgrade; one whose gate differs gets a named conflict on that script. `src/cli.ts` is the repository's own copy, so the upgrade reports the template's change to it and never overwrites it.

Action: add `if (import.meta.main)` before the last line of `src/cli.ts` (the call to `runProcess`) by hand, since the upgrade does not change it.
