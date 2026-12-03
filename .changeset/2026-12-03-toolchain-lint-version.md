---
"bun-typescript-template": patch
---

Moved `typescript-eslint` from 8.73.0 to 8.74.0 in the template, `generated-repository/settings/package.json`, `README.md`, the template `bun.lock`, and the Kernel lockfile (`generated-repository/bun.lock`) under the Release-age wait. This is groundwork for type-aware lint on the native compiler without turning that path on yet: no separate `@typescript/native` peer was installed for lint, the existing `@typescript/native` (`npm:typescript@7.1.0-beta`) compiler alias stays untouched, and lint continues to use the `typescript` 6.0.2 alias.

Action: Run the Template upgrade, then `bun install`.
