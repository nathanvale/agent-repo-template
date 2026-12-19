---
"bun-typescript-template": minor
---

Fixed the lint rules `repair-through-refusal-line` and `entry-names-repair` accepting refusal text only in a file named `refusal-entry.ts`. A repository whose glossary avoids a word in that name could not satisfy both those rules and the names check. A repository can now list its own refusal files in `package.json`:

```json
{ "refusalFiles": ["src/shared/refusal-line.ts"] }
```

Each file reads the `package.json` nearest it, and paths are read from the folder that holds that `package.json`; in a workspace, a package's files read the package's own `package.json`. Each listed file may hold `Repair:` text, and an entry point may import `runEntry` from it. A file named `refusal-entry.ts` stays allowed, and every other file is still refused. A listed path that is not a file stops the lint run, naming the `package.json` and the path.

Action: none, unless the repository renames its refusal file; then add `refusalFiles` to `package.json`.
