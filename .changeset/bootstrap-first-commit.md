---
"bun-typescript-template": minor
---

Bootstrap writes a `CLAUDE.md` that loads `AGENTS.md`, and the generated `AGENTS.md` gains a "First commit" section (the order that turns on the commit hook, and a staging line that names every written path, links included) and a "Template upgrades" section (what `.template.json` records, the `upgrade plan` and `upgrade apply` commands run from the template checkout, and that a Pin move is separate). A Workspace repository's `public-surface.json` now lists the test-support declarations its names check refused on the first commit.

Action: An existing repository receives `CLAUDE.md` and the new `AGENTS.md` sections on its next Template upgrade. A repository that already added its own `CLAUDE.md` gets a `conflict-add` row for it; keep one pointer line.
