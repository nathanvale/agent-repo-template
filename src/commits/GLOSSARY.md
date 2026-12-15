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
Hosted check run it too. In both, the `commit-msg` hook runs
`check:commit-labels --message-file` on the commit being made and its staged
paths. It is a kind of Gate.

**Ticket line**:
A visible line of its own in a pull request body that names the ticket:
`Closes #N` (any letter case) or `Part of #N` (either may name `owner/repo#N`
and carry trailing text), or `No ticket: <reason>` with a filled-in reason for a
pull request with none. `commits message --from-env` refuses a body without one.
See also Stray closing keyword.
_Avoid_: closes line (for a ticket line)

**Stray closing keyword**:
A GitHub closing keyword (close, fix or resolve, in any form) directly before an
issue reference, even across a line break, on a line that does not itself start
with a closing keyword and reference. GitHub closes that issue on merge, so
`commits message --from-env` refuses it. See also Ticket line.
_Avoid_: negated closing keyword (for a stray closing keyword)

**No-fault line**:
A visible line of its own in a pull request body, `no-fault: <file>: <reason>`,
that excuses a new or changed refusal in that file from having a Planted fault.
With `PR_BASE` set, `commits message --from-env` refuses a branch that adds a
`Repair:` refusal in a file no Planted fault patches and no No-fault line
names, and refuses a No-fault line with no file or no filled-in reason.
_Avoid_: fault waiver, no-fault escape (for a no-fault line)
