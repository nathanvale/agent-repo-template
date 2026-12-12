---
"bun-typescript-template": patch
---

The generated Hosted check's `check` job now lists `permissions` before `runs-on`, and its timeout comment sits above `runs-on`, so the `timeout-minutes: 15` line has no template change beside it. A repository that already raised its own `timeout-minutes` from 10 to 15 (such as Wiki Core) now gets `.github/workflows/ci.yml` merged with no conflict on its next Template upgrade; the job's settings are unchanged.

Action: Nothing to do by hand. A repository that raised `timeout-minutes` to 15 keeps its line, and the upgrade merges the rest of `.github/workflows/ci.yml`.
