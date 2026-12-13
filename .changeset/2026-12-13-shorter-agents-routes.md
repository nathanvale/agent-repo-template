---
"bun-typescript-template": minor
---

The check routes and naming routes blocks in `AGENTS.md` keep only commands an agent cannot find in `package.json` scripts. Removed: the whole gate and run everything lines (`bun run check`), the quick loop (`bun run test:quick`), the Stop hook and pending lines in the template (`bun run stop-hook`, `bun run pending`), and the names check line (`bun run check:names`, which the commit hook and `bun run check` run). Bootstrap writes the shorter blocks and records their hashes in `.template.json`.

Action: Run the Template upgrade to take the shorter blocks; `check:standards-block` then accepts them.
