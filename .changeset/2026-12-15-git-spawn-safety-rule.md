---
"bun-typescript-template": minor
---

`config/git-environment-rules.mjs` now also holds the `git-spawn-safety` lint rule, which refuses a `git` spawn whose `env` does not set `GIT_OPTIONAL_LOCKS` and `GIT_NO_LAZY_FETCH`, or which has no bound. The template applies it to its own `src/` and `scripts/`, and a generated repository's `eslint.config.mjs` turns it on for its `src/` (`packages/*/src/` in a Workspace repository) and `scripts/`. Bootstrap's read of the template's commit and the kernel Pin's network git now run with the git safety settings.

Action: After the Template upgrade, run `bun run lint`. For each `git-spawn-safety` refusal in the repository's own code, pass `env: gitEnvironment(process.env)` from `scripts/git-environment.ts` and a `timeout` (for `Bun.spawn` and `Bun.spawnSync`) in the spawn's options object.
