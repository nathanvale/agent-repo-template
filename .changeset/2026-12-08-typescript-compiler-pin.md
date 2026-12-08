---
"bun-typescript-template": patch
---

Moved the native compiler pin (`@typescript/native`) from `npm:typescript@7.1.0-beta` to `npm:typescript@7.1.1-rc` in the template, `generated-repository/settings/package.json`, `README.md`, `src/toolchain/toolchain.ts`, `bun.lock`, and the Kernel lockfile (`generated-repository/bun.lock`). Generated repositories receive the `7.1.1-rc` compiler pin for faster, lower-memory type-checking and standard-library type fixes while keeping `typescript@6.0.2` for ESLint and `typescript@7.0.2` inside `fallow-type-aware`.

Action: Run the Template upgrade, then `bun install`.
