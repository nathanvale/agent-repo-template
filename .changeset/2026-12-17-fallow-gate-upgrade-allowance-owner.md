---
"bun-typescript-template": patch
---

Restrict `TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS` in `scripts/check-fallow-gate.ts` (via the new `scripts/fallow-upgrade-allowance.ts` owner) so the environment variable is accepted only while a Template upgrade is uncommitted (comparing the index `.template.json` revision against `HEAD` under `--staged`, and the working tree against `HEAD` otherwise). Once the upgrade commit exists, local, `--staged`, and Hosted check runs ignore the variable and derive the allowance from the upgrade commit record, requiring every listed entry to also be added to `.fallowrc.json` by that same commit, and refusing malformed `TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS` or `.template.json` JSON with the parse error named.

Action: Generated repositories receive the updated `scripts/check-fallow-gate.ts` and `scripts/fallow-upgrade-allowance.ts` on their next Template upgrade. `TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS` no longer widens the Fallow gate allowance after an upgrade commit exists.
