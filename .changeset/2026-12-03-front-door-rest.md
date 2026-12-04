---
"bun-typescript-template": patch
---

Moved the rest of the template's own runnable scripts into its front door: `bun src/cli.ts fault-replay run`, `planted-fault add`, `test area`, `pin report`, `kernel-trial`, `bootstrap` and `cli-inventory check` give JSON output, help and a Repair line on every refusal, with git calls routed through `gitEnvironment` and `verify-cli` scenarios in `verify/`. Removed `scripts/kernel-trial.ts`, `scripts/kernel-trial-command.ts`, `scripts/pin-move-report.ts`, `scripts/planted-fault-patch.ts`, `scripts/planted-fault-verdict.ts`, `scripts/planted-faults.ts` and `scripts/test-area.ts` along with their entries in `glue-recorded.json`. Generated repositories are unchanged: no action.
