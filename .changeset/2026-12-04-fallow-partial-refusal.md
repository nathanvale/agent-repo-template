---
"bun-typescript-template": patch
---

When a generated repository's `quality:fallow` or `quality:fallow:gate` refuses on a baseline completeness mismatch, both routes now probe Fallow's type-aware JSON and print each partial subject (`<path>:<line> <exported name>: <reason_code>. <explanation>`) with a Repair line, or a Repair line pointing to `--format json` and `semantic.status` when no partial subject is present. Generated repositories adopt `scripts/check-fallow.ts`, the updated `scripts/check-fallow-gate.ts`, and the updated `quality:fallow` script through a Template upgrade.
