---
"bun-typescript-template": minor
---

The entry rule `entry-names-repair` now matches a refusal entry by its import: `runEntry` passes only when imported from a `refusal-entry.ts`, and `runProcess` only from `agent-cli-kernel`; for a Workspace package entry its Repair names a `refusal-entry.ts` in that package's `src/`. A Template upgrade that changes a path the repository lists under `changesets.gatedPaths` now writes a changeset naming the package that holds it, instead of an empty changeset or none, and refuses with a Repair in a Workspace whose root is not a package. The generated `AGENTS.md` asks for a changeset that names a version level, not an empty one. The upgrade gate's base-not-an-ancestor cause, the CLI inventory's refused count and `writeCliError` for an error with no message each name their own cause and Repair, and the four branch checks share one base-fetch Repair.

Action: After the Template upgrade, an `if (import.meta.main)` block whose `runEntry` is declared in the same file or imported from a module other than a `refusal-entry.ts` fails `bun run lint`; import `runEntry` from the `refusal-entry.ts` the lint message names.
