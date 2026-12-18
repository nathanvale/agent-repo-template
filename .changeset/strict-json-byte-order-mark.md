---
"bun-typescript-template": patch
---

Added `parseStrictJson(bytes)` and `parseStrictJsonText(text)` to `scripts/strict-text.ts`. `parseStrictJson` refuses invalid UTF-8 like `decodeStrict`, drops one leading byte-order mark as `Response.json()` and `Bun.file().json()` do, and returns `ok`, `not-utf8` or `not-json` instead of throwing; `parseStrictJsonText` does the same for text you already decoded, such as `readRootedText(...).text`. `decodeStrict` still keeps a leading byte-order mark, so text keeps its exact bytes, and the template's own recorded-hits files still refuse one by name.

The `no-whole-body-text` Repair, and the other strict-text rules, now name both for JSON. A repository that moves a `.json()` call, or a `.text()` result it parses as JSON, onto `decodeStrict` and `JSON.parse` had started refusing JSON saved with a byte-order mark.

The Fallow base settings reader in `check:recorded-health-sizes` now reads a base `.fallowrc.json` saved with a byte-order mark instead of refusing it as invalid settings syntax.

Action: where your code runs `JSON.parse` on `decodeStrict(...).text` or `readRootedText(...).text`, call `parseStrictJsonText` on that text instead, or `parseStrictJson` on the bytes.
