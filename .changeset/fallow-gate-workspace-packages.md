---
"bun-typescript-template": patch
---

The commit hook's Fallow gate no longer refuses every commit in a Workspace repository once `origin/main` exists. The gate checks the staged files in a temporary worktree that had only the root `node_modules`, so a `types` entry installed in a package's own `node_modules` could not be found and Fallow refused with "baseline analysis identity is incompatible in: completeness". The worktree now also gets each package's `node_modules`, with its links kept as they are, so a workspace import still resolves to the staged files and not the working ones.

Action: Nothing to do by hand. A repository that copied this fix into its own `scripts/check-fallow-gate.ts` takes the template's version on its next Template upgrade.
