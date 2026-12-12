---
"bun-typescript-template": minor
---

Bootstrap now records each template-owned file in `public-surface.json` under `templateOwnedPaths`, as its Git mode and abbreviated blob id, and a generated repository's `bun run check:branch` (so its Hosted check on a pull request) runs `bun run check:template-owned-paths`. That check refuses a pull request that changes, renames or deletes a template-owned file by hand, naming each file. A Template upgrade pull request passes when each such file holds what the template renders at the new `.template.json` `templateRevision`, so a conflict resolution that keeps the rendered content passes too. Repository-owned files (`src/commands.ts`, `src/cli.ts`, `tests/cli.test.ts`, `README.md`), shared files the upgrade merges (`package.json`, root settings files, `.github/`, `AGENTS.md`) and the template files a repository edits by design (`GLOSSARY.md`, `GLOSSARY-MAP.md`, `CODING_STANDARDS.md`, `mise.lock`, `recorded-hits/`) are never refused.

Action: the next Template upgrade adds `templateOwnedPaths` and the check. An open pull request that edits a template-owned file then needs the fix made upstream in the template, or a line `Template-owned edit: <reason>` in its changeset. A repository whose `public-surface.json` has no `templateOwnedPaths` is refused with a Repair to run the Template upgrade.
