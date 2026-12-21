---
"bun-typescript-template": patch
---

`repository/git-spawn-environment` now reads each argument in the function that wrote it. Before this, a stripped environment handed from one local helper to another, or read by an inner function from the outer function's parameter, was refused as unstripped. `process.env` handed through the same local helpers is still refused. A parameter whose caller the rule cannot see is admitted, as before, even when a helper copies it first. An overloaded or declared function used as the helper no longer crashes the lint run.

Action: In a generated repository, if `bun run upgrade apply` stops because `recorded-hits/eslint-suppressions.json` holds suppressions that no longer occur, run `bun run lint --prune-suppressions` and then `bun run format` in the upgrade worktree it names, and rerun the same apply command. Done when apply creates the upgrade branch.
