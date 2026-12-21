---
"bun-typescript-template": minor
---

`repository/rooted-file-reads` now refuses spellings it missed: the callback `open` from `node:fs`; an opener read off a namespace without a call (`promisify(fs.readFile)`, `const read = Bun.file`); a destructured opener under a computed key; a destructured opener in a nested pattern (`{ promises: { readFile } }`); `export *` and `export * as` from `node:fs`, `node:fs/promises` or `bun`; and a re-export of the `default` or `promises` namespace. It no longer refuses a type-only specifier such as `export { type readFileSync }`.

Action: In a generated repository, if `bun run upgrade apply` stops with `gate-adoption-required` for the lint gate, move each `repository/rooted-file-reads` call it lists onto `readRootedText`, `readRootedFile` or `writeRootedFile`, then rerun the same apply command. If it stops because `recorded-hits/eslint-suppressions.json` holds suppressions that no longer occur, run `bun run lint --prune-suppressions` and then `bun run format` in the upgrade worktree it names, and rerun the same apply command. Done when apply creates the upgrade branch.
