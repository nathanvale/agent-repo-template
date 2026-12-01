---
"bun-typescript-template": patch
---

Record predating public-declaration name hits during template upgrades, admit them without approval in `check:names --against` when the same declaration existed at base with that word, keep existing owner `recorded-hits.json` entries, exclude `tests/template/names-check/recorded-hits.json` from `check:file-size`, and accept soft-wrapped `_Avoid_` notes in `GLOSSARY.md`.
