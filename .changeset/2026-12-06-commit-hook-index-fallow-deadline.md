---
"bun-typescript-template": minor
---

Respect Git's commit index (`GIT_INDEX_FILE`) in the Names check and in `pre-commit` auto-format re-staging, so `git commit <path>` and `git commit -a` judge the commit's own index and leave auto-formatted paths clean in `git status`. Add a bounded timeout (`FALLOW_GATE_TIMEOUT_MS`, default 60,000 ms) with process-group termination (`SIGTERM`, grace, `SIGKILL`) and `finally` worktree cleanup to the Fallow gate.
