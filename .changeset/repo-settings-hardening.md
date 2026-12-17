---
"bun-typescript-template": patch
---

Harden repo-settings validation, workflow check parsing, git/gh subprocess handling, and direct apply safety: refuse malformed bypass_actors and required_reviewers entries, enforce the allowed fork_pr_contributor_approval union and positive artifact retention days, cap workflow matrix expansion and reject duplicate contexts or pull_request path/target triggers, check candidate ruleset exclude parity and live ruleset validity, fail closed on malformed check_runs, strip GIT_CONFIG_* and GIT_SHALLOW_FILE with async capped gh subprocess teardown, replace existsSync/readFileSync with bounded reads, and require --allow-remove-unmanaged-rules before direct apply removes unmanaged ruleset rules.
