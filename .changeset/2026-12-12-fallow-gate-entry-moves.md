---
"bun-typescript-template": patch
---

The Fallow gate (`scripts/check-fallow-gate.ts`) no longer refuses a pure move of a file that already has a Fallow entry. When every file an old `ignorePatterns`, `entry` or `boundaries.coverage.allowUnmatched` pattern matched is renamed with unchanged content (`git diff -M` reports `R100`), and the new pattern that replaces it is the old pattern with a renamed file's folder prefix swapped and matches exactly those moved files, the gate accepts the new pattern without the upgrade allowance. A rename that also edits the file, a moved pattern that changes shape (such as a literal path that becomes `packages/**` or `**/probe.ts`) or matches more, fewer or other files, and a new entry with no matching rename are still refused, naming the entry. The new reader lives in `scripts/fallow-entry-moves.ts`, and the audit report reading moves from `scripts/check-fallow-gate.ts` into `scripts/fallow-audit-report.ts`, which keeps the gate under Fallow's 500-line file limit.

Action: Generated repositories get the updated `scripts/check-fallow-gate.ts` and the new `scripts/fallow-entry-moves.ts` and `scripts/fallow-audit-report.ts` on their next Template upgrade. Nothing else changes: a move of a file and its pattern in one commit then passes the commit hook and `bun run check` without `TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS`.
