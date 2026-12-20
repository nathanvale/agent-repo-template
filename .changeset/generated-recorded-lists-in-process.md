---
"bun-typescript-template": patch
---

Generated repositories now name `recorded-hits/in-process-functions.json` in `public-surface.json`'s `recordedLists`, so `check:names --against <base>` refuses a rise in a file's `unhit` count or a new entry that has no `approved` field. Before this, the generated selection left the file out, and its allowance could grow without approval. An upgrade-recorded `absent` entry for a template-owned file that is new since the base passes without approval, matching `check:in-process-functions`.

Action: In a generated repository, if the Template upgrade reports a conflict on `recordedLists` in `public-surface.json`, keep `"recorded-hits/in-process-functions.json"` in the resolved list. Give every new entry in `recorded-hits/in-process-functions.json` an `approved` field naming the upgrade pull request (`bun run check:in-process-functions -- --record --approved <upgrade pull request>`), until `bun run check:names --against origin/main` passes.
