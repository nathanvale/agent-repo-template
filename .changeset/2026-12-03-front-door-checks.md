---
"bun-typescript-template": patch
---

Moved the template's own commit, changeset and Turborepo steps into its front door: `bun src/cli.ts commits check`, `changesets gate` and `tasks run` give JSON output, help and a Repair line on every refusal, and `bun run check` now runs `tasks run build test` for its Turborepo step. `scripts/check-commits.ts` and `scripts/check-gated-paths.ts` are gone, and the new `scripts-are-glue` lint rule in the template's own `eslint.config.mjs` refuses an exit code, a throw or logic in `scripts/`, with the scripts Bootstrap copies and the ones still to move recorded as its exception. The template gains pointer skills for the kernel's `agent-cli-kernel` and `verify-cli` skills and a `Kernel skills` section in `AGENTS.md`. Generated repositories are unchanged: no action.
