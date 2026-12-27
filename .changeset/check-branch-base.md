---
"bun-typescript-template": minor
---

Resolve a real base commit in generated repositories when `origin/main` is missing: use explicit `BASE` (refusing non-zero if it does not resolve), then `origin/main`, then the local `main` merge base on other branches, then the first commit on any branch (`main`, `master` or a topic branch) when more than one commit exists. The check names the base it used, and both the branch gates and `quality:fallow:gate` share the resolver. When commits exist to compare but no base can honestly be found (a shallow clone, several root commits, unrelated histories, or history Git cannot read), `bun run check` refuses non-zero with a repair naming `BASE=<commit>`. A brand new repository with nothing to compare still exits 0, and its very last line states `Notice: incomplete: branch gates skipped` with the reason and repair.
