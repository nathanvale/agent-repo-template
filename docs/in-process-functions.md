# In-process functions gate

`check:in-process-functions` (`scripts/check-in-process-functions.ts` in generated repositories, `generated-repository/scripts/check-in-process-functions.ts` in the template) reads the LCOV coverage report Bun writes to `.coverage/lcov.info` and refuses any change whose changed or added source files are not exercised in-process.

## Scope roots

The gate judges source files (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.mjs`, `.cjs`, excluding `.d.ts`, `.d.mts`, `.d.cts`, and test files) under:

- `src/`
- `scripts/`
- `generated-repository/scripts/`
- `config/` (lint rule modules copied by Bootstrap, which load in-process through `hits()`)
- `packages/<name>/src/` (in Workspace repositories)

Storybook stories (`*.stories.ts` and `*.stories.tsx`) are left out: they run in a browser, so they can never appear in a Bun coverage report. Rule 6 keeps other code out of them.

## Rules

1. **Complete, valid report:** When any in-scope source file or `recorded-hits/in-process-functions.json` changed, or when `.coverage/lcov.info` (or an explicit `--report`) is present, the report must exist, parse cleanly as LCOV, and have no leftover `.lcov.info.*.tmp` files beside it. A missing or unreadable report when in-scope files changed is always refused and never read as "nothing changed". Pull requests that touch only docs or tests with no coverage report written exit 0 cleanly.
2. **Changed files appear in the report:** A changed source file absent from `.coverage/lcov.info` (for example, only exercised by spawning a child process) is refused unless recorded as `absent: true` in `recorded-hits/in-process-functions.json`. A TypeScript file with only types is accepted without a record: the gate removes the types with Bun and with TypeScript, and accepts the file only when neither leaves any code (a lone `export {};` counts as none). An enum, a constant or a side-effect import is code. So is an import not written as `import type`, even `import { type A }`, because TypeScript and web bundlers keep it.
3. **No unhit function growth:** A changed source file's unhit functions (`FNF - FNH`) must not exceed its recorded count in `recorded-hits/in-process-functions.json` (zero if not listed).
4. **New files allow zero unhit functions:** A source file added since the base must appear in the report with zero unhit functions. In a generated repository, a new file that `public-surface.json` lists under `templateOwnedPaths` (added by a Template upgrade, its tests kept in the template) passes when recorded as `absent: true`; if any `templateOwnedPaths` entry is not a string, none is trusted.
5. **Shrink-only recorded list:** Any entry in `recorded-hits/in-process-functions.json` whose file no longer exists, is now covered when recorded as `absent: true`, or has fewer unhit functions than recorded is refused as stale so the list only shrinks.
6. **Only a story imports a story:** Any tracked or new TypeScript or JavaScript file that is not a story and imports one is refused, whether or not the change touched it. The gate resolves each import, so a package name or a link that leads to a story counts too. This includes test files. An `import type` passes, since no code comes with it. A changed file that is not UTF-8 text, or is over 16 MiB, is refused, because its imports cannot be read. The rule sees imports, re-exports, `import()` and `require()` with a fixed path. It does not see a path worked out while the code runs, a story started another way (a `package.json` script, `bin` or `exports` entry, a worker or a child process), or an `exports` condition that Bun does not use.

## Swap leak limitation

Bun's LCOV output (`FNF` and `FNH` without `FN` or `FNDA` lines) reports how many functions in a file were found and hit, not which functions were unhit. For a file with a non-zero recorded count, a change could cover one previously unhit function and introduce one new unhit function at the same total count, and this gate cannot distinguish the swap. New files allow zero unhit functions and carry the strictness.

## Repair

- **Absent or unhit functions:** Add a test that imports and calls the file's functions in-process, then run `bun run test` and `bun run check:in-process-functions` again.
- **Story imported:** Move the code that is needed out of the story into a file that is not a story, and import that file.
- **Missing, malformed, or incomplete report:** Remove `.coverage`, run `bun run test`, and rerun `bun run check:in-process-functions`. In a Workspace repository, remove the named `packages/<name>/.coverage` and run `bunx turbo run test --force`; without `--force`, Turborepo can restore a leftover file from its cache. For another report named with `--report`, write that file again with the command that makes it, then rerun the same command.
- **Stale recorded entry:** Lower `unhit` or remove the entry in `recorded-hits/in-process-functions.json`, then rerun `bun run check:in-process-functions`.
- **Initial recording on upgrade:** Run `bun run test`, then `bun run check:in-process-functions -- --record --approved <upgrade pull request>` to generate `recorded-hits/in-process-functions.json`. In a generated repository the list may only shrink without approval (`bun run check:names --against <base>`), so every first entry needs `approved`. The one exception is an `absent` entry for a template-owned file that is new since the base, which passes without approval.
