---
"bun-typescript-template": patch
---

A commit on Linux is no longer refused now and then with `check:names: ENOENT: no such file or directory, lstat '.../next-index-<number>.lock'`. The commit hook runs its checks side by side, and the Fallow gate, or now and then the lint check, made Git replace the index file while another check was looking it up. `.githooks/pre-commit` now gives each of them its own copy of the index, and removes the copies when the hook ends or is stopped. The gate now waits for Git to finish writing before it stops.

Action: Generated repositories get the updated `.githooks/pre-commit` and `scripts/check-fallow-gate.ts` on their next Template upgrade.
