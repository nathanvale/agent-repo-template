---
"bun-typescript-template": patch
---

Generated repositories that already took the squash-governance upgrade must apply their repository settings so squash merges and the default-branch ruleset match `repository-settings.json`.

Action: Run `bun run repo-settings --plan`, then `bun run repo-settings --apply` as an account with admin on the repository.
