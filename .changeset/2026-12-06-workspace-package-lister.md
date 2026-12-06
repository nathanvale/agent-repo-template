---
"bun-typescript-template": minor
---

Add the copied `scripts/package-lister.ts` Package lister and wire the Names check's Workspace package test placement and Public surface package rule through it, removing the hard-coded `packages/<name>/src/` path. One-package repositories keep their existing behavior.
