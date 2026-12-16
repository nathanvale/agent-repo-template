---
"bun-typescript-template": minor
---

`public-surface.json` takes an optional `contentPaths` array of glob patterns for notes and other non-code files. The names check (`bun run check:names`) no longer judges the names of new files a content path matches, or of a new folder that holds only such files, in every mode: `<path>`, `--staged`, `--tool-call` and `--against <base>`. Code, scripts, tests, config and repository docs stay checked: a pattern is refused, with its Repair, unless it starts with a literal folder other than `src`, `scripts`, `tests`, `config`, `docs`, `packages`, `recorded-hits` or a dot folder, ends in a literal file extension that is not code, uses only the `*` and `?` wildcards, and can share no file with an `exports`, `consumedExports` or `importers` pattern. With no `contentPaths`, nothing changes. `public-surface.json` is now a recorded list: `--against <base>` refuses a content path the base does not list until a reviewed change approves it under `approved.contentPaths`, keyed by the pattern.

Action: To skip names under a content folder, add `"contentPaths": ["wiki/**/*.md"]` (your own folder and extension) and `"approved": { "contentPaths": { "wiki/**/*.md": "<ticket or pull request that agreed it>" } }` to `public-surface.json`; if it lists `recordedLists`, add `"public-surface.json"` to that list so `--against` guards new content paths.
