# Standards block refusals

`check:standards-block` checks that template-owned marked blocks in `CODING_STANDARDS.md`, `AGENTS.md`, `GLOSSARY.md`, and `docs/agents/` match the hashes recorded in `.template.json`.

When a required file is missing or unreadable, restore it from the Template upgrade and run `bun run check:standards-block` again from the repository root.
