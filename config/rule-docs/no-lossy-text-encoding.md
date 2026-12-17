# no-lossy-text-encoding

A `"utf8"` or `"utf-8"` string literal passed to a decoding call or as an `encoding` option on a decoding call.

## Why

Node and Bun file reads and buffer `.toString("utf8")` replace invalid UTF-8 byte sequences with U+FFFD instead of refusing them, so corrupt bytes slip past parsers silently. Write calls (such as `writeFileSync(path, text, "utf8")`) are admitted because encoding a well-formed string is lossless; use `encodeStrict` when validating untrusted strings for lone surrogates.

`readdir` and `readdirSync` file names are intentionally excluded from this rule: `readdir` returns decoded strings by default and returns `Buffer` names only with `encoding: "buffer"`, while APFS on macOS hides non-UTF-8 file names. Revisit if a finding shows non-UTF-8 directory entries escaping on Linux.

## Bad

```ts
const text = readFileSync(path, "utf8");
const content = buffer.toString("utf-8");
```

## Good

```ts
import { decodeStrict, readRootedText } from "./strict-text.ts";

const read = readRootedText(root, path, limitBytes);
const decoded = decodeStrict(buffer);
```
