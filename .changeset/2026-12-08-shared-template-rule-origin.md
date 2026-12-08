---
"bun-typescript-template": patch
---

Extract the expression-origin resolver from `config/template-rules.mjs` into `config/template-rule-origin.mjs` so `tests-no-sleep` and `process-runner-only` share one resolver. `tests-no-sleep` now also catches `globalThis.Bun.sleep`, nested destructuring from `globalThis`, and static template literal member keys, and `config/template-rules.mjs` drops back below the 5,000-token file-size limit.
