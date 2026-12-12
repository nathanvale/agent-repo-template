---
"bun-typescript-template": minor
---

A generated repository's lint now gives TypeScript under `examples/` the type-checked rules: `recommendedTypeChecked`, `consistent-type-assertions` with no `as`, `switch-exhaustiveness-check` that does not count a `default` as covering a union, `no-explicit-any`, `no-non-null-assertion`, `no-console`, `no-locale-compare`, `no-in-operator`, and a refusal of `process.exit` that says to set `process.exitCode`. The generated `tsconfig.json` includes `examples/**/*.ts`, so the type-checked rules can read each example's types. Both the one-package and the Workspace configs carry the block.

Action: On its next Template upgrade, a repository with TypeScript under `examples/` turns red for each floating promise, `as` cast, `switch` missing a union case or `process.exit` there; bun run lint names each one.
