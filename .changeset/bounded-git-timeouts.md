---
"bun-typescript-template": patch
---

`check:names` and `check:recorded-health-sizes` now run git through one bounded reader, `scripts/bounded-git.ts`. A git call that outlives its limit is reported as a timeout naming the command, the limit and how to rerun the check. A git call stopped by a signal inside its limit (as when a test's own time limit kills it) is named as stopped by that signal, with the limit. Before, a stopped git was reported as `git ... failed:` with no cause. Action: none; a repository that edited `scripts/glossary.ts`, `scripts/staged-texts.ts` or `scripts/recorded-hits-git.ts` keeps its edit through the upgrade merge.

Tests removed: tests/template/names-check/symbol-gate.test.ts 1: moved unchanged to tests/template/names-check/names-check-test-placement.test.ts, beside the other whole-repository read, under its 30 s bound.
