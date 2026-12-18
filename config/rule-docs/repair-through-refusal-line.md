# repair-through-refusal-line

Refuses a string literal or template literal containing `Repair:` outside `refusal-entry.ts`.

A repository whose glossary avoids a word in that name can list its own refusal files under `refusalFiles` in the `package.json` nearest each file, as paths from the folder that holds that `package.json`. In a workspace, a file under `packages/x/` reads `packages/x/package.json`, not the root one:

```json
{ "refusalFiles": ["src/shared/refusal-line.ts"] }
```

Each listed file may hold `Repair:` text too, and `entry-names-repair` accepts a `runEntry` imported from it. A file named `refusal-entry.ts` stays allowed. A listed path that is not a file (missing, or a folder) stops the lint run naming the `package.json` and the path, so a missing file is never read as allowed. ESLint reads `refusalFiles` once per process, so an editor's ESLint server needs a restart after a change to it.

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
