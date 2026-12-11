---
"bun-typescript-template": patch
---

The test runner's leftover scan no longer crashes when another user's folder appears in the system temp folder during a run (seen on hosted runners as a root-owned `systemd-private-*` folder). It now checks a folder's owner before looking inside it, and a folder whose run mark cannot be read counts as having none.

Action: Run Template upgrade to take the fixed `scripts/test-run.ts` (and, in a Workspace repository, `packages/test-support/src/test-run.ts`). No other change is needed.
