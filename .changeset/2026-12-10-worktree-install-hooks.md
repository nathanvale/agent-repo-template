---
"bun-typescript-template": minor
---

Add `post-checkout` and `post-merge` Git hooks that run `bun install --frozen-lockfile` from the checkout root when `git worktree add` makes a new worktree, and when a switch, checkout, pull or merge changes `bun.lock`. They find Bun through `mise which bun`, then `PATH`, and only warn: when Bun is missing or the install fails they print one line naming the cause and the repair to stderr and exit 0, so the Git command still succeeds. In the template, the pre-push hook still refuses a push without `node_modules`. The Fallow gate's scratch worktree now opens with hooks off, so the commit hook does not install into it.

Action: An existing repository receives `.githooks/post-checkout`, `.githooks/post-merge` and the updated `scripts/check-fallow-gate.ts` on its next Template upgrade; its `core.hooksPath` already points at `.githooks`, so they run from then on.
