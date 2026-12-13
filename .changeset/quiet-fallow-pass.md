---
"bun-typescript-template": patch
---

A passing `bun run check` in a generated repository no longer prints Fallow's whole JSON report: the Fallow step is silent on a pass, as CODING_STANDARDS.md T6 asks of agent-facing output. Run `bun run quality:fallow` to see the full report on a pass. `check:static` now runs Fallow through `quality:fallow:check` (`scripts/check-fallow.ts`), which writes the report unchanged, with Fallow's exit code, when Fallow fails (a report over 64 MiB is cut there, with a line on standard error naming `bun run quality:fallow`). `quality:fallow` itself is unchanged and still prints the whole report.

Action: Nothing to do by hand. A Template upgrade brings `scripts/check-fallow.ts`, `quality:fallow:check` and the new `check:static`; a repository that edited its own `check:static` keeps its edit and can swap `bun run --silent quality:fallow` for `bun run --silent quality:fallow:check` to get a silent pass.
