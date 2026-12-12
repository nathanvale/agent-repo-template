---
"bun-typescript-template": patch
---

A generated repository gains `scripts/branch-changes.ts`, which resolves the base, runs Git with the environment `scripts/git-environment.ts` owns (whose `gitEnvironment` now also removes the hook variables `GIT_PREFIX`, `GIT_SUPER_PREFIX` and `GIT_QUARANTINE_PATH`, for the template's own Git calls too), and lists the paths a branch changes. `scripts/check-gated-paths.ts` now uses it instead of its own copy of that plumbing; its refusals and their Repair lines are unchanged.
