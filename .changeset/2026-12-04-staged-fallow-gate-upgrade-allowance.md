---
"bun-typescript-template": patch
---

Accept a Template upgrade commit's recorded Fallow skip-list and rule changes in `scripts/check-fallow-gate.ts --staged` when `TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS` is unset, using the same upgrade-commit allowance as `bun run check`. Follow-up commits after an upgrade commit before `origin/main` records the new template revision now pass the pre-commit hook, while unlisted `ignorePatterns` entries and spoofed commits that do not change `.template.json` remain refused.
