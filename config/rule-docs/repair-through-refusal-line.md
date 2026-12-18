# repair-through-refusal-line

Refuses a string literal or template literal containing `Repair:` outside `refusal-entry.ts`.

## Why

Every refusal line printed by the template or a generated repository must carry a `Repair:` instruction and a docs link (`RefusalLine`). Hand-writing `Repair:` in a plain string or template literal bypasses the `RefusalLine` brand and lets refusals leave without a docs link.

## Bad

```ts
process.stderr.write(
  "check-names: missing glossary. Repair: add GLOSSARY.md.\n",
);
```

## Good

```ts
import { refusalDocsUrl, refusalLine } from "./refusal-entry.ts";

const docs = refusalDocsUrl({ page: "check-names" });
process.stderr.write(
  `${refusalLine({
    cause: "check-names: missing glossary.",
    repair: "add GLOSSARY.md.",
    docs,
  })}\n`,
);
```
