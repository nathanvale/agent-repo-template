---
"bun-typescript-template": minor
---

Dropped `"DOM"` from `compilerOptions.lib` in `tsconfig.base.json` so browser globals such as `window` and `document` are TypeScript compile errors while Bun and ESNext globals remain available.

Action: Template upgrade merges `"lib": ["ESNext"]` into `tsconfig.base.json` (shared JSON file). If a generated repository intentionally targets the browser, add `"DOM"` to `lib` in its own `tsconfig.json`, which extends the base; not in `tsconfig.base.json`, which the Template upgrade owns. Otherwise remove accidental browser global references.
