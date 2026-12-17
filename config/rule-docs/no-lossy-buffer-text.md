# no-lossy-buffer-text

Calling `.toString()` with no arguments on a `Buffer` or `Uint8Array`.

## Why

`buffer.toString()` defaults to lossy UTF-8 decoding that replaces invalid byte sequences with U+FFFD instead of refusing them. Decoding through `decodeStrict` from `strict-text.ts` refuses invalid UTF-8 and preserves the `TypeError` cause.

## Bad

```ts
const text = run.stdout.toString();
```

## Good

```ts
import { decodeStrict } from "./strict-text.ts";

const decoded = decodeStrict(run.stdout);
```
