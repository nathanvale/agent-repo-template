---
"bun-typescript-template": patch
---

`repository/git-spawn-environment` now reads each argument in the function that wrote it. Before this, a stripped environment handed from one local helper to another, or read by an inner function from the outer function's parameter, was refused as unstripped. An environment that reaches the spawn as `process.env` through the same helpers is still refused.

Action: In a generated repository, if `bun run lint` reports a suppression for `repository/git-spawn-environment` that no longer occurs, run `bun run lint --prune-suppressions`. Done when `bun run lint` passes.
