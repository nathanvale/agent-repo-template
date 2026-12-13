---
"bun-typescript-template": minor
---

Bootstrap writes a `CLAUDE.md` that loads `AGENTS.md`, and the generated `AGENTS.md` gains a "First commit" section (the order that turns on the commit hook, and a staging line that names every written path, links included) and a "Template upgrades" section (what `.template.json` records, the `upgrade plan` and `upgrade apply` commands run from the template checkout, and that a Pin move is separate). A Workspace repository's `public-surface.json` now lists the test-support declarations its names check refused on the first commit.

Action: An existing repository receives `CLAUDE.md` on its next Template upgrade; one that already added its own `CLAUDE.md` gets a `conflict-add` row for it, so keep one `@AGENTS.md` line. A Template upgrade rewrites only the Marked blocks of `AGENTS.md`, so the "First commit" and "Template upgrades" sections reach new repositories only: copy them by hand from a fresh Bootstrap if you want them. The README's steps are a starting copy, so an upgrade shows their change as `template-copy-changed` and leaves your README as it is.
