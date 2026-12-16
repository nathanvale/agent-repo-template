# Agent Guide

- For CLI kernel behaviour or missing planning records, use the
  [CLI kernel authority and record owners](cli-kernel.md).
- For opening, reviewing, or merging a pull request, use the
  [pull request workflow](pull-requests.md).
- For issue, spec, ticket or label work on GitHub, use the
  [issue tracker](issue-tracker.md).
- For a problem found outside your task, use the
  [support tracker](support-tracker.md).
- For a triage role named by a skill, use the
  [triage labels](triage-labels.md).
- For the glossaries and decision records to read before exploring an area,
  use the [domain docs](domain.md).
- For choosing a test area or reproducing a failed hosted check, use
  [Checks](#checks).

## Checks

Run the full suite and timing-sensitive cases on a hosted check or on the
test host named in the brief.

For a new or changed refusal or bound, give it a planted fault (see
[rule T5](../../CODING_STANDARDS.md#t5)). The pull request message step in
the `check` job refuses a new or changed `Repair:` refusal whose file no
planted fault patches. When no planted fault can show a refusal, write a
line `no-fault: <file>: <reason>` in the pull request body.

Before a push, `bun run check:branch` (and the pre-push hook) replays every
Touched fault since the branch left `origin/main` (`BASE` overrides it); a
branch that touches no fault adds under a second.
