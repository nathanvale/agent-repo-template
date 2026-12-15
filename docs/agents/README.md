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
- For choosing a test area or reproducing a failed hosted check, use
  [Checks](#checks).

## Checks

Run focused tests with `bun run test:area <area>`. Run it without an area
to list the choices. Run the full suite and timing-sensitive cases on
a hosted check or on the test host named in the brief.

For a new or changed refusal or bound, give it a planted fault (see
[rule T5](../../CODING_STANDARDS.md#t5)). The pull request message step in
the `check` job refuses a new or changed `Repair:` refusal whose file no
planted fault patches. When no planted fault can show a refusal, write a
line `no-fault: <file>: <reason>` in the pull request body.

When the pull request message step is red, read the title and body into
`PR_TITLE` and `PR_BODY` without pasting them into the command, then run
`commits message --from-env` with `PR_BASE` set:
`PR_TITLE="$(gh pr view <n> --json title --jq .title)" PR_BODY="$(gh pr view <n> --json body --jq .body)" PR_BASE=origin/main bun src/cli.ts commits message --from-env`.
`bun run check:commits <base>` remains available to install, type-check and
lint each commit locally. For a red `fault-replay` job, run
`bun run fault-replay <id>`; add `--fresh` to replay it even when the Fault
result store remembers it KILLED. Before a push, `bun run check:branch` (and
the pre-push hook) replays every Touched fault since the branch left
`origin/main` (`BASE` overrides it), the same set the `fault-replay` job
replays; a branch that touches no fault adds under a second.

`bun run doctor` verifies the pinned Bun, the installed toolchain, fallow's
readiness and the machine's load, and names a repair for each failure.

A fault replay gives each planted fault one verdict: KILLED, SURVIVED, STALE,
BROKEN or TIMEOUT. A remembered fault is not replayed: it reports the KILLED
verdict an earlier replay of the same Fault key stored, and the replay counts
it apart. The pull request `fault-replay` job restores and saves that store;
the nightly replays every fault with `--fresh`. The per-commit check gives each
commit GREEN or RED.

The names check runs as a test, as a hook when a file is created, and at
commit.
