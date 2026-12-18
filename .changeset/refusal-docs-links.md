---
"bun-typescript-template": minor
---

Every refusal line printed by `runEntry`, `formatLabelRefusal`, the Names check, the prose gate, and moved-paths reporting now routes through `refusalLine({ cause, repair, docs })` in `scripts/refusal-entry.ts` and ends with a docs link (`RefusalDocsUrl`). `EntryRefusal` now requires `docs: RefusalDocsUrl`, and the new ESLint rule `repository/repair-through-refusal-line` refuses hand-written `Repair:` strings outside `refusal-entry.ts` (with pre-existing hits recorded in `recorded-hits/eslint-suppressions.json`).

Action: After running the Template upgrade, add `docs: refusalDocsUrl({ page: "entry-refusal" })` (imported from `scripts/refusal-entry.ts`) to any custom `runEntry` caller in your repository so `bun run typecheck` passes.
