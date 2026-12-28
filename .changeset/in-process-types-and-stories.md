---
"bun-typescript-template": patch
---

`check:in-process-functions` no longer refuses two kinds of file that can never appear in a Bun coverage report. A TypeScript file with only types passes when no code is left after Bun removes its types; an enum, a constant, a side-effect import or an import not written as `import type` is still code. Storybook stories (`*.stories.ts` and `*.stories.tsx`) are left out of the check, and a file that is not a story, a test included, is now refused when it imports one, so other code cannot hide in a story.

Action: If the check names a file that imports a story, move the code it needs out of the story into a file that is not a story.
