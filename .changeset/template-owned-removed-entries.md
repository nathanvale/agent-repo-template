---
"bun-typescript-template": patch
---

Fixed `bun run check:template-owned-paths` passing a branch that only removes a file's entry from `templateOwnedPaths` in `public-surface.json`. Once such a branch merged, every later hand edit to that file passed unjudged. A branch with no Template upgrade that removes an entry is now refused, naming the file, with a Repair to put the entry back; only a Template upgrade takes an entry out.

Fixed the kernel Pin read (`pin:move`, Template upgrade and doctor) choosing a catalog field by field where Bun 1.4.5 chooses one catalog scope as a whole: `workspaces` when it holds `catalog` or `catalogs`, otherwise the top level, and the top level only when a `workspaces` key exists. A top-level `catalogs.default` beside a `workspaces.catalog` is no longer refused as a duplicate, and a top-level catalog Bun never reads is no longer read.

Action: none. The next Template upgrade rewrites `scripts/check-template-owned-paths.ts`.
