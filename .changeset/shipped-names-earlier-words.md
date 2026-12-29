---
"bun-typescript-template": patch
---

A Template upgrade no longer stops at `check:names` in a Workspace repository because of a name the template added. `packages/test-support/src/test-run.ts` exported `lateFailureWaitOffVariable`, and a repository made before that name existed refused its words "late" and "off". It is now `failureWaitVariable`; the environment variable it names is still `FAULT_REPLAY_LATE_FAILURE_WAIT_OFF`. A template test now checks every shipped name against the words of an earlier Workspace repository.

Action: Run Template upgrade. If your own code imports `lateFailureWaitOffVariable`, import `failureWaitVariable` instead.
