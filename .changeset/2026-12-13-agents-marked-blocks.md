---
"bun-typescript-template": minor
---

The Template upgrade now rewrites only the template's marked blocks in `AGENTS.md` (the check routes and naming routes) and keeps every line outside them byte for byte. A hand edit inside a block is replaced with the template's text, with a notice naming the block; a missing block is added at the end with a notice. `AGENTS.md` leaves the whole-file `templatePaths` list in `public-surface.json`, so the template no longer claims the whole file. Template text outside the blocks, such as the check command line, no longer reaches an upgraded repository.

Action: Repositories may now edit `AGENTS.md` outside the marked blocks; keep repository rules outside `<!-- BEGIN:... -->` and `<!-- END:... -->`.
