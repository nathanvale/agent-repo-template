# Template upgrade gate refusals

`bun run upgrade-gate` verifies that Template upgrade succeeds from recorded base commits to the target commit.

When it exits with an uncaught error, resolve the cause named in the refusal, remove any leftover worktree shown by `git worktree list` using `git worktree remove`, and run `bun run upgrade-gate` again.
