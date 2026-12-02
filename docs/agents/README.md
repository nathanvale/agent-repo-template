# Agent Guide

- For CLI kernel behaviour or missing planning records, use the
  [CLI kernel authority and record owners](cli-kernel.md).
- For opening, reviewing, or merging a pull request, use the
  [pull request workflow](pull-requests.md).
- For choosing a test area or reproducing a failed hosted check, use
  [Checks](#checks).

## Checks

Run focused tests with `bun run test:area <area>`. Run it without an area
to list the choices. Run the full suite and timing-sensitive cases on
a hosted check or on the test host named in the brief.

For a new or changed refusal or bound, give it a planted fault (see
[rule T5](../../CODING_STANDARDS.md#t5)).

For a red `commits` job, run `bun run check:commits <base>`. It installs,
type-checks and lints each commit at its own head. For a red `fault-replay`
job, run `bun run fault-replay <id>`.

`bun run doctor` verifies the pinned Bun, the installed toolchain, fallow's
readiness and the machine's load, and names a repair for each failure. It also
warns when an agent session lacks `AGENT=1` or `NO_COLOR=1`, when the
`turborepo`, `domain-modeling` or `taxonomy-design` skill is missing, and when
Turborepo telemetry is on; it only reads. `bun run setup` runs the doctor, then
Turborepo's `build` and `test`, and prints `Ready.` or the first failing step
with its repair.

A fault replay gives each planted fault one verdict: KILLED, SURVIVED, STALE,
BROKEN or TIMEOUT. The per-commit check gives each commit GREEN or RED.

The names check runs as a test, as a hook when a file is created, and at
commit.
