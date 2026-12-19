# no-whole-body-text

Calling `.text()` or `.json()` on `Bun.file(...)`, `Response`, `Bun.stdin`, or a subprocess stream.

## Why

Whole-body `.text()` and `.json()` helpers decode untrusted bytes lossily, replacing invalid UTF-8 sequences with U+FFFD before JSON parsing or callers ever see them. Read bytes and decode through `strict-text.ts` so invalid UTF-8 is refused explicitly. `decodeStrict` keeps a leading byte-order mark so text keeps its exact bytes; `.text()` and `.json()` drop one, so parse JSON with `parseStrictJson` (bytes) or `parseStrictJsonText` (text), which do the same.

## Bad

```ts
const text = await Bun.file(path).text();
const data = await response.json();
```

## Good

```ts
import {
  decodeStrict,
  parseStrictJson,
  parseStrictJsonText,
  readRootedText,
} from "./strict-text.ts";

const read = readRootedText(root, path, limitBytes);
const settings =
  read.kind === "read" ? parseStrictJsonText(read.text) : undefined;
const decoded = decodeStrict(new Uint8Array(await textResponse.arrayBuffer()));
const data = parseStrictJson(new Uint8Array(await jsonResponse.arrayBuffer()));
if (data.kind !== "ok") throw data.cause;
```
