---
"bun-typescript-template": patch
---

Tighten `preserve-caught-error` (`requireCatchParameter: true` and `errorClassNames` for `CliError`) and add `repository/no-swallowed-catch` to template and generated ESLint configs. Catch blocks that rethrow must bind the caught error and pass `{ cause }`, and bare catch blocks without a `throw` or zero-parameter promise `.catch()` callbacks are refused in `src/` and `scripts/`. When a generated repository violates either rule during an upgrade, `bun run upgrade apply` stops with `gate-adoption-required`.
