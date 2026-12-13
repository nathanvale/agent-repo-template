---
"bun-typescript-template": minor
---

The template's touched fault replay now compares with where the branch left `origin/main`, before a push and on the pull request alike. `bun run fault-replay --changed-since <base>` diffs from the merge base of `<base>` and `HEAD`, so `main`'s own later commits select nothing; a base that shares no history with `HEAD` (an unfetched or shallow clone) is refused with a Repair line instead of selecting from unrelated trees, and it searches tracked files for a moved Anchor only when a changed file holds that Anchor's line. On a branch that touches no planted fault the selection takes 0.2 s instead of 28 s (1151 fault records), and on a three-commit range it names the same 118 faults in 2.2 s instead of 26.8 s. The pre-push hook replays against `origin/HEAD` (or `origin/main`) instead of the commit last pushed, and the new `bun run check:branch` runs the same replay against `BASE`, `origin/main` unless set. Each replayed fault keeps its existing per-step bound (`FAULT_REPLAY_STEP_SECONDS`, 300 s by default) and its STALE, SURVIVED and BROKEN Repair lines.

Action: Nothing to do: generated repositories carry no planted faults, and the template's own hooks take the change on checkout. Run `bun run check:branch` before a push to see the same touched fault verdicts the pull request `fault-replay` job reports.
