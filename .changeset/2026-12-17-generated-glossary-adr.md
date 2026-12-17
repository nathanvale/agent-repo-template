---
"bun-typescript-template": minor
---

A generated `GLOSSARY.md` now ends with a Marked block, `agent-repo-template-glossary`, that defines **ADR** with the same text as the template's own glossary. Bootstrap writes the block and `.template.json` records its hash as `glossaryBlockSha256`, so `check:standards-block` refuses a hand edit inside it. Because the block defines ADR, the names check now accepts a name that uses "adr" outside `docs/adr/`, such as `scripts/adr.ts`, which it refused before. A Template upgrade adds the block after the repository's own glossary lines and keeps those lines.

Action: If your repository already defines **ADR** itself, delete that entry on the upgrade branch: in `GLOSSARY.md` it repeats the block, and in a context glossary the glossary contract refuses it as defined in two glossaries. Keep your own words above the block.
