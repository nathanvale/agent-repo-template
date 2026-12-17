---
"bun-typescript-template": patch
---

Made `bun run upgrade apply --no-check` run `bun install` in the upgrade worktree, so it skipped only `bun run check` and the recorded-hits step. The upgrade commit ran the repository's own pre-commit hook, which needs `node_modules`, so a `--no-check` apply could never commit, and rerunning rebuilt the worktree without the install. When a hook still refused the upgrade commit, the Repair now named a commit command for the kept worktree that kept the commit message and the Fallow skip list, then a rerun of `apply` to create the branch from that commit.
