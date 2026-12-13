---
"bun-typescript-template": patch
---

A passing `bun run check` in a generated repository prints one Fallow line, `quality:fallow: no new Fallow issues. Run bun run quality:fallow for the full report.`, in place of Fallow's whole JSON report. `check:static` now runs Fallow through `scripts/check-fallow.ts`, which writes the report unchanged, with Fallow's exit code, when Fallow fails (a report over 64 MiB is cut there, with a line on standard error naming `bun run quality:fallow`). `quality:fallow` itself is unchanged and still prints the whole report.

Action: Nothing to do by hand. A Template upgrade brings `scripts/check-fallow.ts` and the new `check:static`; a repository that edited its own `check:static` keeps its edit and can swap `bun run --silent quality:fallow` for `bun --no-install scripts/check-fallow.ts` to get the short line.
