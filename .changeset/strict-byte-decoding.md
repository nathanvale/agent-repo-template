---
"bun-typescript-template": patch
---

Add `scripts/strict-text.ts` (`decodeStrict`, `encodeStrict`, `readRootedText`, and `strictUtf8Decoder` with `fatal: true` and `ignoreBOM: true`), deepen `scripts/branch-changes.ts` with `gitPathList` and strict UTF-8 decoding, and enable five strict-decoding ESLint rules (`repository/no-lossy-text-encoding`, `repository/decoder-owner`, `repository/no-whole-body-text`, `repository/no-lossy-buffer-text`, and `repository/git-path-list-owner`) in `src/` and `scripts/` across template and generated configs. When a generated repository violates any of the new rules during an upgrade, `bun run upgrade apply` stops with `gate-adoption-required`.
