# Names check refusals

`check:names` checks file names, folder names, public declarations, glossary terms, test file placement, and Markdown prose against `GLOSSARY.md` and `GLOSSARY-MAP.md`.

## Avoid word

A file, folder, or public declaration uses a word listed under `_Avoid_` in a glossary file.

Look in the glossary first and rename it using the preferred term the refusal names.

## Qualify word

A file or folder name uses a word from `_Qualify_` on its own with no qualifying word.

Look in the glossary first and add a word that says which kind it is.

## Stale recorded hit

A recorded hits file lists a hit that no longer occurs in the repository.

Remove the stale entry from the recorded hits file named in the refusal.

## Unused term

A glossary term does not appear in any tracked file outside the glossary files and is not listed in `recorded-hits/unused-terms.json`.

Use the term in tracked files, remove it from its glossary file, or record it in `recorded-hits/unused-terms.json` with the ticket that will use it.

## Stale unused term

`recorded-hits/unused-terms.json` lists a term that is no longer defined in `GLOSSARY.md` or is now used by a tracked file.

Remove the entry from `recorded-hits/unused-terms.json`.

## Workspace root folder

A Workspace repository contains files under a root `src/` or `tests/` folder instead of inside a Workspace package.

Move the files under the owning Workspace package's `src/` or `tests/` folder, then run `bun run check:names --staged` again.

## Test file placement

A test file sits outside the folders that `repository.json` (`testAreas`) or the owning Workspace package's `tests/` folder allows.

Move the test file into an allowed test folder, or add its folder to `testAreas` in `repository.json`, then run `bun run check:names` again.

## Prose avoid word

A Markdown document uses a word listed under `_Avoid_` in a glossary file.

Look in the glossary first and replace the word with the preferred term named in the refusal.

## Prose noted word

A Markdown document uses a word that a glossary notes under `_Avoid_` with context.

Look in the glossary first; if you mean the glossary term, replace the word with that term.
