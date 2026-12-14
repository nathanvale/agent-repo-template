---
"bun-typescript-template": minor
---

Enforce `@typescript-eslint/switch-exhaustiveness-check` (with `considerDefaultExhaustiveForUnions: false`) and TypeScript `erasableSyntaxOnly: true` in both the starter kit and generated repositories; prove `quiet-test-output.ts` keeps throwing bodies, throwing `afterEach` hooks, and `done(error)` red; consolidate the six shared test lint rules into `config/kernel-test-rules.mjs`, `config/comment-markers.mjs`, and `config/value-origin.mjs` (enabling `tests-stub-tools` and weeding `config/template-rules.mjs` from `recorded-hits/file-size.json` and `recorded-hits/fallow-health.json`); and document single-package `src/` versus Workspace `packages/` layout in generated `AGENTS.md` while proving fresh bootstrapped repositories emit zero Fallow `matched 0 files` warnings.
