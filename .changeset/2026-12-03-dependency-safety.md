---
"bun-typescript-template": minor
---

Added a Release-age wait and an advisory gate to the template and every generated repository. `bunfig.toml` sets `minimumReleaseAge = "3d"`, so Bun refuses to resolve an npm package version published less than three days ago. A version already recorded in `bun.lock` still installs, so the wait does not screen an existing lockfile. The Hosted check runs `bun audit --audit-level=high` right after install and fails on a high or critical advisory. Both lockfiles move `cross-spawn` from 7.0.6 to 7.1.2, which clears the critical Windows command-injection advisory GHSA-ghv9-86vm-4v8m. In the template, `bun run doctor` now reports each Dependency advisory as a warning that names the direct dependency bringing the package in (read from `bun why <package>`, without `--top`) and the repair, carries the cause when `bun why` itself fails, and reports "audit unavailable" as a warning when `bun audit` cannot run. The check routes in `AGENTS.md` gain "Why a package is installed: `bun why <package>`" and "Urgent patch inside the 3-day wait: `bun update <package> --minimum-release-age-excludes=<package>`".

Action: Run the Template upgrade, then `bun install` to refresh the lockfile. If `bun audit --audit-level=high` fails in your repository, run `bun why <package>` for each package it names and update the direct dependency that brings it in.
