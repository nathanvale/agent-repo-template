---
"bun-typescript-template": minor
---

A new lint rule, `repository/git-spawn-environment`, refuses a `git` spawn in `src/`, `scripts/` or `tests/` whose `env` does not come from the stripped environment helper in `scripts/git-environment.ts` (`gitEnvironment`, `withoutRepositoryLocation` or `stagedEnvironment`). Generated repositories get the rule in both layouts. `withoutRepositoryLocation` now also strips `GIT_PREFIX`, `GIT_SUPER_PREFIX` and `GIT_QUARANTINE_PATH`, and the Copilot review instructions drop the line the rule now enforces.

Action: Run the Template upgrade, then `bun run lint`. Pass `env: gitEnvironment(process.env)` to each `git` spawn the rule names.
