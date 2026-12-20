---
"bun-typescript-template": patch
---

The file size gate, the names check and Biome formatting now skip the dependency lock folders that `mise lock` writes (`.config/mise/locks/` and `.mise/locks/`), through one shared predicate in `scripts/generated-files.ts` that also covers `bun.lock`. A repository can now commit mise's npm and pypi lock sidecars without recorded hits or reformatting that would break mise's recorded digests.

Action: Run Template upgrade to receive the new script and merge the two ignore lines into biome.json (a shared file merged with the repository's own edits).
