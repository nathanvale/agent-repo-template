---
"bun-typescript-template": minor
---

The changeset check in a generated repository, `scripts/check-gated-paths.ts`, now also gates the paths a repository lists itself, as glob patterns in `package.json` under `"changesets": { "gatedPaths": [...] }`, read from the merge base and the index and added to the template's own gated paths. A listed path changed with no changeset is refused with the usual Repair; with no list, or an empty one, the check behaves as before; a `changesets` value that gives no list of non-empty patterns is refused with a Repair naming the shape to write.

Action: A repository that edits `scripts/check-gated-paths.ts` by hand to gate its own paths (such as Wiki Core's `isRepositoryGatedPath` for `recorded-surface.json` and `skills/`) takes the template's `scripts/check-gated-paths.ts` unchanged and writes those paths in `package.json` as `"changesets": { "gatedPaths": ["recorded-surface.json", "skills/**"] }`.
