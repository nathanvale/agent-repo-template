---
"bun-typescript-template": minor
---

Added the Bun Support floor beside the `mise.toml` pin, stray Bun version drift scanning across skills, docs, workflows, and fixtures, `mise.toml` release-age wait checks, automatic `mise.lock` regeneration during Template upgrade, and the scheduled Latest Bun check workflow.

Action: Run the Template upgrade so `package.json` sets `devEngines.packageManager.version` to `">=1.4.5 <2.0.0"`, `scripts/check-toolchain.ts` gains the Support floor and drift checks, and `mise.lock` regenerates via `mise lock bun --platform linux-x64,linux-arm64,macos-arm64`.
