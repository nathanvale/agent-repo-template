---
"bun-typescript-template": minor
---

`check:static` now runs Fallow's production pass, `bun run quality:fallow:test-only-exports` (`scripts/check-test-only-exports.ts`). It runs `fallow dead-code --production` and refuses an export in `src/` that no production code reaches (only tests use it, or nothing does), naming the export and its file with a Repair line: use it from production code, move it into the test, or delete it. Exports already in that state are recorded hits in `recorded-hits/fallow-test-only-exports.json`, which only shrinks: the pass also refuses a listed export it no longer finds, and the names check refuses a change that adds an entry without an `approved` field.

Action: Nothing to do by hand. The Template upgrade changes `quality:fallow:record-hits`, so it reruns it, and that run records every existing test-only export in `src/` into `recorded-hits/fallow-test-only-exports.json`. Commit that file with the upgrade. To pay one down later, make the export reachable from production code, move it into its test, or delete it, then remove its entry.
