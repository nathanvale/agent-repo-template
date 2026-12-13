---
"bun-typescript-template": patch
---

The template's tests that check which files ship to a generated repository now derive the expected scripts and application files from `public-surface.json`, each export mapped through the Recipe copy that reads its folder, instead of a hand-kept list or count. A new shipped path listed in `public-surface.json` and its Recipe copy needs no test edit, and a Recipe copy whose `only` list misses an exported file still fails the kernel row and recipe tests, naming the file. The Overlay test no longer pins the Path map at 18 rows.

Action: Nothing to do in a generated repository. In the template, list a new shipped file in `public-surface.json` `exports` and its Recipe copy; the tests follow both.
