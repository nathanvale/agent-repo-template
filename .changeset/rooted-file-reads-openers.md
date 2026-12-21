---
"bun-typescript-template": minor
---

`repository/rooted-file-reads` now refuses spellings it missed: the callback `open` from `node:fs`; an opener read off a namespace without a call (`promisify(fs.readFile)`, `const read = Bun.file`); a destructured opener under a computed key; a destructured opener in a nested pattern (`{ promises: { readFile } }`); `export *` and `export * as` from `node:fs`, `node:fs/promises` or `bun`; and a re-export of the `default` or `promises` namespace. It no longer refuses a type-only specifier such as `export { type readFileSync }`.

Action: In a generated repository, if `bun run upgrade apply` stops with `gate-adoption-required` for `repository/rooted-file-reads`, move each named call onto `readRootedText`, `readRootedFile` or `writeRootedFile`, or record it as the refusal says, until `bun run lint` passes.
