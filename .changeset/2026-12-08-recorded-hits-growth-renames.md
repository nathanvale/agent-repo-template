---
"bun-typescript-template": minor
---

The hosted recorded-hits growth check now follows renamed files. A pull request that moves files with recorded Fallow or lint hits passes once each hit is re-keyed to the new path. `check:branch` no longer runs Fallow's `--fail-on-baseline-growth`; `check:recorded-health-sizes` refuses new Fallow keys instead. If you edited `check:branch` by hand, remove `bun run --silent quality:fallow -- --fail-on-baseline-growth --baseline-base "${BASE:-origin/main}" &&` yourself. One rule is stricter: a recorded lint hit whose file was renamed and whose count grew now needs a new `approved` text, even if its entry already carried one. A new recorded Fallow hit is admitted only with a Recorded-hit approval in `recorded-hits/fallow-approvals.json` naming its ticket, reason and owner. Re-key approvals with their file when it moves, and delete an approval with its hit.
