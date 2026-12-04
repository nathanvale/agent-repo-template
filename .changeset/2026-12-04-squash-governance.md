---
"bun-typescript-template": minor
---

Govern squash merges on pull requests instead of per-commit CI checks: remove the `commits` job from the template's `ci.yml`, validate pull request titles and bodies in the `check` job with `bun src/cli.ts commits message --from-env`, and add rule T7 to `CODING_STANDARDS.md` and `docs/agents/pull-requests.md`. A generated repository that takes this upgrade gets squash as its only merge method when its owner runs `bun run repo-settings --apply`.

Action: Run `bun run repo-settings --plan`, then `bun run repo-settings --apply` as an account with admin on the repository.
