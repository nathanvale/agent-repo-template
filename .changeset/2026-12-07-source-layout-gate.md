---
"bun-typescript-template": patch
---

Move `no-loose-source-with-subjects` from `generated-repository/settings/eslint.config.mjs` into `config/template-rules.mjs` using ESLint's `context.cwd`, so both the template and generated repositories share one Layout rule definition with identical generated lint behaviour.
