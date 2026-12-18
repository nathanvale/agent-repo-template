---
"bun-typescript-template": patch
---

Fixed the prose gate refusing template-written text in a generated repository whose glossary avoids a word the template uses, such as "upgrade". The note telling a reader who writes a Marked block, and where the repository's own lines go, now sits inside the block in `CODING_STANDARDS.md` and the five `docs/agents/` files, so the prose gate skips it with the rest of the block.

Action: none. The next Template upgrade moves the note into each block and drops the old copy above it, unless the repository reworded that copy, which it then keeps as its own text.

Fixed the template's glossary block naming `docs/adr/`, a folder a generated repository may not have yet, which failed a repository's own test that every path its glossary names exists. The ADR entry now names no path; `docs/agents/domain.md` already says where decision records live, when they exist.

Fixed the prose gate refusing an accepted or superseded decision record under `docs/adr/` for a word the glossary now avoids. Such a record is frozen, so the gate skips its body, reading the status from the record's front matter `status:` or a `Status:` line above its first section. A proposed record and every other file stay checked.

Fixed the toolchain check's Bun version scan (D11) refusing a tracked symbolic link to a folder inside the repository, such as a skill folder linked from `.agents/skills/`. The scan now skips a link that resolves inside the repository. It refuses a link out of the repository, a link to nothing or that loops, and any file it cannot read, naming that cause and a repair to make the entry a readable file, rather than a hardcoded Bun version.
