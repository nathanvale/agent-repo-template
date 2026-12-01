# Generated gates

Bootstrap ships the template's names-check and file-size scripts through the
recipe. The file-size gate keeps the same tokenizer pin and an empty recorded
list. It runs in `check` and pre-commit. Create a Git index before running its
tracked-file scan.

The names hook checks staged names, including the initial commit. The PR check
compares names against its base. Starter declaration data identifies the
scaffold's initial export; a test compares that data with the copied source.
Public-surface data lists exact template paths so upgrades can install tooling
without adding those names to the owner's glossary. Local glossary-map links
supply context terms. Existing owner glossaries stay untouched on upgrade.

The public-surface data selects the names check's recorded lists. Fallow health
records keep their existing owner: the Fallow baseline-growth check and the
recorded-health-sizes check. This preserves their first-baseline adoption rules
and accepts the empty record format Fallow writes, without changing the
template's own names-check policy.

Witnessed: [d53008db](https://github.com/nathanvale/bun-typescript-template/commit/d53008db4b338b7a58c835eb1db34cd3340cc374)
(the hook skipped unknown names before the initial commit).
