---
"bun-typescript-template": patch
---

`bun run repo-settings --plan` and `apply` now refuse with `DOMAIN_REPOSITORY_SETTINGS_CANDIDATE_RULESET` when no ruleset has the configured name but another ruleset has the same target and conditions. Before, apply created a second ruleset beside it, and two active rulesets on one branch could block every pull request. The refusal names each candidate ruleset and its id, and apply makes no write at all.

Action: If `bun run repo-settings --plan` refuses on a candidate ruleset, rename that ruleset on GitHub to the configured name (so the next apply updates it) or delete it, then rerun. The fix reaches `scripts/repository-settings/` on the next Template upgrade.
