---
"bun-typescript-template": patch
---

The commit hook's Fallow gate no longer refuses every commit in a Workspace repository where a tsconfig `types` entry is installed only in a package's own `node_modules`. Once `origin/main` exists, the gate checks the staged files in a temporary worktree, and that worktree had only the root `node_modules`, so Fallow could not find the types and refused with "baseline analysis identity is incompatible in: completeness". The worktree now also gets a link to each package installed in a tracked package's own `node_modules`. A link to another workspace package reaches the staged files, not the working ones.

Action: Nothing to do by hand. A repository that copied this fix into its own `scripts/check-fallow-gate.ts` takes the template's version, and the new `scripts/fallow-installed-packages.ts`, on its next Template upgrade.
