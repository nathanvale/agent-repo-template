# Commits glossary

This glossary owns the words of the commit checks under `src/commits`.

**Commit label**:
The conventional commit type at the start of a commit subject, such as `test`
in `test(scope): ...`. A label is a promise about what the commit changes: a
`test` label promises test paths only.
_Avoid_: commit prefix (for the commit label)

**Test path**:
A path the Commit label gate counts as test-only: one inside a `tests`,
`test`, `__tests__`, `fixtures` or `test-support` folder, or a file whose name
holds `.test.` or `.spec.`. `src/commits/labels.ts` keeps
the one list.

**Commit label gate**:
The gate that refuses a commit whose Commit label promises test paths only but
which changes a path that is not a Test path, naming the commit and each such
path. The template runs it as `commits labels`; a generated repository runs it
as `check:commit-labels` inside `check:branch`, so `check`, `check:pr` and the
Hosted check run it too. It is a kind of Gate.
