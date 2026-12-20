---
"bun-typescript-template": patch
---

Generated repositories now name `recorded-hits/in-process-functions.json` in `public-surface.json`'s `recordedLists`, so `check:names --against <base>` refuses a rise in a file's `unhit` count or a new `absent` entry that has no approval. Before this, the generated selection left the file out, and its allowance could grow without approval.

Action: In a generated repository, after the Template upgrade, add `"recorded-hits/in-process-functions.json"` to `recordedLists` in `public-surface.json` if the upgrade kept your own list, then run `bun run check:names --against origin/main`.
