---
"bun-typescript-template": patch
---

Move the Names check's two recorded lists (`recorded-hits/names-check.json` and `recorded-hits/unused-terms.json`) into `recorded-hits/` and move its Public surface settings (`public-surface.json`) to the repository root beside `names-plain-words.json`, updating every reader and adding the three paths to the Template upgrade's moved-list step so nothing is written under `tests/template/`.

Action for generated repositories: none (the Template upgrade moves the three files automatically).
