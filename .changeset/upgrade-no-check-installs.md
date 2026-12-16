---
"bun-typescript-template": patch
---

`bun run upgrade apply --no-check` now runs `bun install` in the upgrade worktree and skips only `bun run check` and the recorded-hits step. The upgrade commit runs the repository's own pre-commit hook, which needs `node_modules`, so a `--no-check` apply could never commit, and rerunning rebuilt the worktree without the install. When a hook still refuses the upgrade commit, the Repair now says to fix and commit in the kept worktree, then rerun `apply` to create the branch from that commit.
