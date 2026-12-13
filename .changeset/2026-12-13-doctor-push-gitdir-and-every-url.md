---
"bun-typescript-template": patch
---

`bun run doctor` now fails its push check when the repository root holds a `.git` file whose gitdir git cannot open (a worktree whose entry was pruned or whose main checkout moved), and names the repair: `git worktree repair` from the main checkout, or recreating the worktree. Before, it reported this broken checkout as having no origin to check. The push check also reads every origin push URL (`git remote get-url --push --all origin`) and warns on each one that uses SSH, with a repair that replaces that URL alone.

Action: Nothing to do by hand.
