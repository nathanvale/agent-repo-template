---
"bun-typescript-template": minor
---

Add the copied `scripts/package-lister.ts` Package lister and wire the Names check's Workspace package test placement and Public surface package rule through it, removing the hard-coded `packages/<name>/src/` path. Match Bun 1.4.5 workspace resolution for `!dir/**` exclusions, dot-prefixed wildcard segments, and package manifests without a non-empty string `name`. One-package repositories keep their existing behavior.
