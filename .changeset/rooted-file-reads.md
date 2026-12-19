---
"bun-typescript-template": patch
---

Add the `repository/rooted-file-reads` ESLint rule in `src/` and `scripts/` across template and generated configs, refusing path-based `node:fs`, `node:fs/promises`, `Bun.file`, and `Bun.write` openers in favor of `readRootedText` (`scripts/strict-text.ts`), `readRootedFile`, and `writeRootedFile` (`agent-cli-kernel/rooted-file`), and migrate `readOutput` in `scripts/build-bundles.ts` onto `readRootedFile`. When a generated repository violates `repository/rooted-file-reads` during an upgrade, `bun run upgrade apply` stops with `gate-adoption-required` until the call sites are migrated or recorded.
