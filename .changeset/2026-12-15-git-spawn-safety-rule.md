---
"bun-typescript-template": patch
---

`config/git-environment-rules.mjs` now also holds the `git-spawn-safety` lint rule, which refuses a `git` spawn whose `env` does not set `GIT_OPTIONAL_LOCKS` and `GIT_NO_LAZY_FETCH`, or which has no bound. The template applies it to its own `src/` and `scripts/`; a generated repository receives the rule in the copied file but its lint configuration does not turn it on, so no generated repository meets a new refusal. Bootstrap's read of the template's commit and the kernel Pin's network git now run with the git safety settings.
