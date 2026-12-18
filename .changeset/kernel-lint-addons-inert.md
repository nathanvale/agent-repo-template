---
"bun-typescript-template": patch
---

The `addons` list that a generated `eslint.config.mjs` passes to `kernelLint` changes no lint rule: at the Pin, the kernel applies it only to the kernel's own source, so `addons: []` lints a generated repository exactly as `["state", "programs"]` or `"all"` does. A template test now fails, naming the reopened ESLint add-on seam question, if a later Pin makes the list matter. The shipped `tests/git-fixture.test.ts` now also checks that the generated git fixture commits as its own identity when the caller has none.

Action: compass, take the template's `eslint.config.mjs` at your next upgrade, which drops your hand edit `addons: ["state", "programs"]` back to `addons: []`, and leave `keep kernelLint addons ["state", "programs"] in eslint.config.mjs` out of that upgrade's `Template-owned edit:` line; your lint does not change. agent-wiki-cli, take the template's `tests/support/git-fixture.ts` the same way and drop its `user.name` and `user.email` edit.
