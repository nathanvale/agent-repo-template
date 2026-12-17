# repository/repair-through-refusal-line

Refuses a string literal or template literal containing `Repair:` outside `refusal-entry.ts`.

Every refusal line printed by the template or a generated repository must carry a `Repair:` instruction and a docs link (`RefusalLine`). Hand-writing `Repair:` in a plain string or template literal bypasses the `RefusalLine` brand and lets refusals leave without a docs link.

## Repair

Build refusal lines with `refusalLine({ cause, repair, docs })` and `refusalDocsUrl({ page, fragment })` from `scripts/refusal-entry.ts`.
