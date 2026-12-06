---
"bun-typescript-template": minor
---

Added `mise.toml` (`min_version = "2026.11.10"`, `[tools] bun = "1.4.5"`) and `mise.lock` (for `linux-x64`, `linux-arm64`, and `macos-arm64`), copied by Bootstrap into generated repositories. Replaced all 13 `oven-sh/setup-bun` workflow steps with `jdx/mise-action@v5` (`version: "2026.11.10"`, `cache: false`) and a D15 failure reporting step, added the copied `scripts/check-toolchain.ts` check (wired into `check:static` and imported by `doctor`), updated `bun run setup` to run `mise install --locked`, added the four mise files to both `turbo.json` files, dropped the Bun version from the bundle banner, and updated `GLOSSARY.md` with Support floor and Latest Bun check. Until the upgrade ticket lands, a Template upgrade takes the template's `mise.lock`, which is right unless the repository ran ahead of the template's Bun pin.

Action: Install mise at least `2026.11.10`, then run `mise install --locked`.
