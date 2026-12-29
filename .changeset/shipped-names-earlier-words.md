---
"bun-typescript-template": patch
---

A Template upgrade of a Workspace repository made at `0e557412` (21 December 2026) no longer stops at `check:names` over the words "late" and "off". `packages/test-support/src/test-run.ts` exported `lateFailureWaitOffVariable`, and `check:names --against` knows only the words a repository had before the upgrade. The export is now `failureWaitVariable`; the environment variable it names is still `FAULT_REPLAY_LATE_FAILURE_WAIT_OFF`. A template test now checks every shipped name against the words of that earlier repository. A repository made at a much earlier revision can still be refused for words that other shipped names use.

Action: Run Template upgrade. If your own code imports `lateFailureWaitOffVariable`, import `failureWaitVariable` instead.
