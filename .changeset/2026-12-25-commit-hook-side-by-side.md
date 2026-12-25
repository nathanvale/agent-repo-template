---
"bun-typescript-template": minor
---

Run the commit hook's independent checks side by side. `.githooks/pre-commit` formats the staged files first, then runs the names check, the file-size check, lint, the staged type check (template only) and the Fallow gate at the same time, so a commit takes about as long as its slowest check. A commit now reports every failing check, each whole and in the earlier order, instead of stopping at the first. The names and file-size checks still judge the staged text from before formatting. A check that a signal kills, or that cannot start, fails the commit. Ctrl-C or a terminated hook stops every check and removes its temporary folders and worktree; on a system without `ps` it stops the Fallow gate and waits for the other tools already running, and the Fallow gate (`scripts/check-fallow-gate.ts`) now removes its temporary worktree when a signal lands while Git is still adding it.

Action: Generated repositories get the updated `.githooks/pre-commit`, `scripts/check-fallow-gate.ts` and `scripts/fallow-process.ts` on their next Template upgrade. `.githooks/repository-pre-commit` still runs first and alone.
