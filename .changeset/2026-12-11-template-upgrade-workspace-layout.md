---
"bun-typescript-template": minor
---

The Template upgrade regenerates a Workspace repository with its stamp layout and merges it at workspace paths. A Workspace package's `package.json`, `bunfig.toml` and `turbo.json` are `shared` and merged by key like their root copies, a Package Configuration array whose first item is `$TURBO_EXTENDS$` keeps that marker first when both sides changed it, the Front door package's starting copies keep the `repository` label, and a change to any Workspace package's `package.json` regenerates `bun.lock`. A base commit whose Bootstrap does not accept `--front-door-package` is refused with `regeneration_failed` naming the option, and a stamp layout whose Front door package is not under `packages/` is refused before any write. The upgrade's changeset names the root package in place of a Workspace package that `.changeset/config.json` ignores, such as the template's `@repo/*` packages.

Action: None for a one-package repository; its upgrade rows are unchanged. A Workspace repository can now be upgraded with `bun run upgrade apply --repository PATH` from the template; if its stamp records a template commit from before `--front-door-package`, record a later one in `.template.json` first.
