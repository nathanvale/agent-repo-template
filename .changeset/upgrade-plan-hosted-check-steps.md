---
"bun-typescript-template": minor
---

`upgrade plan` now lists each `bun run <name>` step in a repository's `check` script that the new Hosted check (`.github/workflows/ci.yml`) will stop running, with a Repair line. Before applying an upgrade that updates `.github/workflows/ci.yml`, move any listed step into the package's `test` or `build` task, or into `check:static`.
