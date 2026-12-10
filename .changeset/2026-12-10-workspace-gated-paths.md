---
"bun-typescript-template": minor
---

Gated paths, the Template upgrade's changeset writer and its Fallow gate scope now cover every Workspace package from the Package lister. In a Workspace repository, `check:changesets` (`scripts/check-gated-paths.ts`) refuses a branch that changes a Workspace package's `src/` or `package.json`, or the root `package.json`, with no changeset; a package's `tests/` change still passes. The changeset writer names each changed Workspace package at patch, and writes an empty changeset when only the root `package.json` changed. The upgrade's Fallow gate names each Workspace package's `src/` for a finding Fallow gives no path. A one-package repository keeps root `src/` and `package.json`. The check now runs its Git commands in its own repository, ignoring a caller's `GIT_DIR`, `GIT_WORK_TREE` or `GIT_INDEX_FILE`.

Action: Nothing to do by hand. The next Template upgrade brings the new `scripts/check-gated-paths.ts`, which imports `scripts/package-lister.ts` that the upgrade already copies. A Workspace repository should expect `check:changesets` to ask for a changeset on a package `src/` or `package.json` change it let through before.
