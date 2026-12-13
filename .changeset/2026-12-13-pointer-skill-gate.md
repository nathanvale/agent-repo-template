---
"bun-typescript-template": minor
---

Made the `.agents/skills/` pointer skills generated files: `check:template-owned-paths` no longer judges them as template-owned hand edits. It regenerates each changed pointer from its `origin/main` copy and the current Pin, with the generator `pin:move` uses, and refuses a file that differs, naming the file and the command that regenerates it. The changeset escape line does not cover a pointer skill. A Pin move now passes its own `bun run check`.

Action: Never edit a pointer skill by hand. If the check refuses one, run `bun run check:template-owned-paths -- --write-pointer-skills`, then commit the regenerated file; make any other change upstream in the template. The next Template upgrade brings the new check script and `scripts/pointer-skill.ts`.
