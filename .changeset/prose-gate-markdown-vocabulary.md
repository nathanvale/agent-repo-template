---
"bun-typescript-template": patch
---

Add the Prose gate to the Names check so bare `_Avoid_:` words in glossaries now also apply to tracked Markdown and agent-doc prose (clear collisions are refused; noted soft Avoid words warn without failing). Generated repositories with existing prose hits can record them in `recorded-hits/prose-vocabulary.json` with `{ "path", "word", "reason" }` entries and reword them over time.
