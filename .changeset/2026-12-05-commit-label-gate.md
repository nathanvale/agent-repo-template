---
"bun-typescript-template": minor
---

Added the Commit label gate: a commit labelled `test:` or `test(scope):` that changes any path outside a test folder (`tests`, `test`, `__tests__`, `fixtures`, `test-support`) or a `*.test.*` or `*.spec.*` file is refused, with a message naming the commit and each offending path. The template runs it on every pull request as `bun src/cli.ts commits labels --base origin/<base>`. A generated repository gains `scripts/check-commit-labels.ts`, `scripts/commit-labels/labels.ts` and a `check:commit-labels` script, and `check:branch` (so `check:pr` and the Hosted check) now runs it against `BASE` (default `origin/main`).

Action: none beyond taking the upgrade. A branch that already holds a `test:` commit changing source must reword that commit or move the source change into its own commit before `bun run check:pr` passes.
