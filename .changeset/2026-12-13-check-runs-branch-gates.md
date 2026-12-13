---
"bun-typescript-template": minor
---

A generated repository's `bun run check` now runs the branch gates (changesets, recorded health sizes, the Names check against the base, commit labels and template-owned paths) after the static checks and before build and test. With no base, as in a repository never pushed, `check` skips them with a notice naming each skipped gate; `bun run check:pr` stays as an alias that refuses without a base. A changeset not yet added with `git add` is named in the changeset gate's refusal, whose Repair says to add it.

Action: `bun run check` now runs the branch gates. The Template upgrade merges the new `check` and `check:pr` scripts into `package.json`; push main or pass `BASE=<commit>` so they run.
