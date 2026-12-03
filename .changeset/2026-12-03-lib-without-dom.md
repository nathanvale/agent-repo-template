---
"bun-typescript-template": minor
---

Dropped `"DOM"` from `compilerOptions.lib` in `tsconfig.base.json` so browser globals such as `window` and `document` are TypeScript compile errors while Bun and ESNext globals remain available.

Action: Template upgrade merges `"lib": ["ESNext"]` into `tsconfig.base.json` (shared JSON file). If a generated repository intentionally targets the browser, keep `"DOM"` in its own `tsconfig.json` or `tsconfig.base.json`; otherwise remove accidental browser global references.
