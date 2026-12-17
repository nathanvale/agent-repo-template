---
"bun-typescript-template": patch
---

Turn on `@typescript-eslint/consistent-type-assertions` (`{ assertionStyle: "never" }`) for `scripts/**/*.ts` (and workspace `packages/repository-checks/src/**/*.ts` and `packages/test-support/src/**/*.ts`) in generated ESLint configs, matching the kernel preset for `src/` and `tests/`. Type assertions (`value as Foo`, `<Foo>value`, `value as unknown as Foo`) are refused while `as const` stays allowed. When a generated repository violates this rule during an upgrade, `bun run upgrade apply` stops with `gate-adoption-required` until it fixes or records its own hits.
