---
"bun-typescript-template": patch
---

The nightly Mutation run now finishes on nights with changed code. Fallow gave its warm-up 2 minutes, which a repository whose tests start programs cannot meet, so those nights failed. The step now allows 25 minutes for the warm-up and 50 for the warm-up and the mutants together, inside a 60 minute job, leaves out a changed file that would need more than 100 test files (`MAX_TEST_FILES`) and names it in the report, and prints Fallow's cause and a Repair in the log when Fallow fails.

Action: Nothing to do by hand. A Template upgrade merges `.github/workflows/mutation.yml` with the repository's own edits.
