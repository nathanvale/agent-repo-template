# decoder-owner

Constructing `new TextDecoder(...)` outside `strict-text.ts`.

## Why

Hand-written `TextDecoder` instances drift on `fatal: true` and `ignoreBOM: true`, leaving silent U+FFFD replacement or inconsistent byte-order mark handling across call sites. Centralizing construction in `strict-text.ts` guarantees one strict decoder (`fatal: true`, `ignoreBOM: true`) and one tagged failure shape with the `TypeError` cause preserved. A default `TextDecoder` drops a leading byte-order mark and `decodeStrict` keeps it, so parse JSON with `parseStrictJson` (bytes) or `parseStrictJsonText` (text), which drop one as `.json()` does.

## Bad

```ts
const text = new TextDecoder("utf-8").decode(bytes);
```

## Good

```ts
import { decodeStrict } from "./strict-text.ts";

const decoded = decodeStrict(bytes);
```
