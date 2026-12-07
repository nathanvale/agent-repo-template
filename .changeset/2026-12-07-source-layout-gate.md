---
"bun-typescript-template": patch
---

Move `no-loose-source-with-subjects` from `generated-repository/settings/eslint.config.mjs` into `config/template-rules.mjs` with an `exemptFiles` option (default `cli.ts` and `commands.ts`). The rule's `src/` root now follows ESLint's working folder (`context.cwd`) instead of the config file's folder; generated repositories keep the default `cli.ts` and `commands.ts` exemptions and message while the template adds `front-door-commands.ts` through the option.
