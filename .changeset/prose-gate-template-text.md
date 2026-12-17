---
"bun-typescript-template": patch
---

The prose gate in `bun run check:names` no longer refuses words the template wrote. In a generated repository it skips the body of every Marked block that `.template.json` records (such as the check routes and upgrade routes blocks in `AGENTS.md`, and the blocks in `docs/agents/`), and every file `public-surface.json` lists under `templateOwnedPaths` or `templatePaths`. Before, a repository whose glossary lists a common word under Avoid could not take a Template upgrade: the refusal pointed at a line that `check:standards-block` forbids editing, so its Repair could not be followed. Lines the repository writes itself, above and below each block, are still checked. The template itself has no stamp, so its own checks are unchanged.
