---
"bun-typescript-template": patch
---

`bun run upgrade plan` now predicts Glossary contract refusals using the same shared read that `bun run upgrade apply` runs, reporting each problem and its Repair line in `predictedRefusals` and in a dedicated plan output section while keeping exit 0. No action is required for generated repositories.
