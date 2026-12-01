---
"bun-typescript-template": patch
---

Generated repositories gain `bun run check:pr` as their pre-push command. It runs the hosted gates with `origin/main` as the default base; set `BASE` to compare another commit. The hosted check calls the same script. Missing bases print a push-first repair, and generated agent instructions explain the changeset requirement. Adopt this command with the next template upgrade.
