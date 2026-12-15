---
"bun-typescript-template": minor
---

Add a `commit-msg` Git hook that runs the Commit label gate on the commit being made. A commit whose subject is labelled `test` but whose staged paths include a non-test path is now refused at `git commit`, naming each such path and a `Repair:` line, instead of one check round later in `check:branch` or the Hosted check. The hook runs `bun run --silent check:commit-labels --message-file <file>`: `scripts/check-commit-labels.ts` and the template's `commits labels` gain a `--message-file` mode that reads the subject from Git's message file and the paths from the index Git commits (so `git commit -a` and `git commit -- <path>` are judged too). It reads no network and runs no other check. Known gap: `git commit --amend` with nothing staged sees no staged paths and passes; `check:branch` still judges the amended commit.

Action: An existing repository receives `.githooks/commit-msg` and the updated `scripts/check-commit-labels.ts` and `scripts/commit-labels/labels.ts` on its next Template upgrade; its `core.hooksPath` already points at `.githooks`, so the hook runs from then on.
