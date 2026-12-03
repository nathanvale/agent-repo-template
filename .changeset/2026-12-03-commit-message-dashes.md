---
"bun-typescript-template": patch
---

Extended `commits check` in the template front door to refuse em dashes and en dashes outside backtick code spans in a commit's subject or body, with the Repair line `replace the dash with a full stop, comma, colon or \`to\``. Generated repositories are unchanged: no action.
