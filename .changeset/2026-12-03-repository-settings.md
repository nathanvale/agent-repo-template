---
"bun-typescript-template": minor
---

Add `bun run repo-settings` (`--plan`, `--apply`, `--explain`) and a read-only Doctor settings drift check backed by one settings definition (`repository-settings.json`). The command derives required status checks from `.github/workflows/ci.yml`, matches the default-branch ruleset by name, normalises before diffing, refuses without admin or on plan limits or duplicate rulesets, enforces settings read-back after every apply, prints the manual checklist on `--plan`, and reads failed rule suite evaluations on `--explain`. Bootstrap copies `repository-settings.json` and the command modules into generated repositories.

Action: Run `bun run repo-settings --plan`, then `bun run repo-settings --apply` as an account with admin on the repository.
