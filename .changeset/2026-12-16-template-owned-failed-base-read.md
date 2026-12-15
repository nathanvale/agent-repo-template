---
"bun-typescript-template": patch
---

`scripts/check-template-owned-paths.ts` in generated repositories now refuses when `git` fails to read `.template.json`, `public-surface.json` or a pointer skill at the merge base (for example a missing object in a partial clone), naming the `git show` cause and a `Repair:` to fetch the base again. Before, it read the failure as a missing file, so the branch counted as a Template upgrade or the merge base as owning no files, and a hand edit to a template-owned file passed. A file that is really absent at the merge base is still read as absent.
