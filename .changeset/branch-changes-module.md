---
"bun-typescript-template": patch
---

A generated repository gains `scripts/branch-changes.ts`, which resolves the base, runs Git with the environment `scripts/git-environment.ts` owns, and lists the paths a branch changes. `scripts/check-gated-paths.ts` now uses it instead of its own copy of that plumbing; its refusals and their Repair lines are unchanged.
