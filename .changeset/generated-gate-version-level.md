---
"bun-typescript-template": minor
---

A generated repository's `scripts/check-gated-paths.ts` (`bun run check:changesets`) now refuses a branch that changes a gated path other than a `package.json` when every changeset it adds is empty, and refuses a `major` changeset with no line after its first that starts with `Action: `, as the template's own gate does. Its no-changeset Repair no longer suggests `changeset add --empty`; it asks for a version level for each package the change reaches.

Action: After the Template upgrade, a branch that changes `src/` or a listed gated path with only an empty changeset fails `bun run check:changesets`: name the package and its version level in that changeset's front matter, as `"<package name>": patch`. A `major` changeset needs a one-line summary first and a later line starting with `Action: `. A version pull request that changes only `package.json` files still passes with an empty changeset.
