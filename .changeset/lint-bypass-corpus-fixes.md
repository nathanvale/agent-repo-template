---
"bun-typescript-template": patch
---

Harden template ESLint rules against bypass spellings: recognize `global.` alongside `globalThis.` in `config/value-origin.mjs`; stop `repository/git-spawn-safety` from trusting arbitrary `.filter(...)` chains over `Object.entries`, verify exact `GIT_OPTIONAL_LOCKS: "0"` and `GIT_NO_LAZY_FETCH: "1"` values, and recognize quoted string literal property names in `config/git-environment-rules.mjs`; handle template-literal keys, aliases, destructuring, and imports in `repository/scripts-are-glue`, `repository/no-swallowed-catch`, `repository/no-lossy-text-encoding`, `repository/decoder-owner`, and `repository/git-path-list-owner`.
