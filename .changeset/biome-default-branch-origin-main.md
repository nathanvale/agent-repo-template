---
"bun-typescript-template": minor
---

Updated `vcs.defaultBranch` from `"main"` to `"origin/main"` in `biome.json` and `generated-repository/settings/biome.json` so `bun run format:changed` compares against `origin/main` instead of a stale local `main`.

Action: None, the Template upgrade carries `biome.json`.
