---
"bun-typescript-template": patch
---

The test preload (`tests/support/test-run-folder.ts`, and `packages/test-support/src/test-run-folder.ts` in a Workspace repository) now reads `FAULT_REPLAY_LATE_FAILURE_WAIT_OFF` once, then removes it from the environment. Its late failure wait stays on unless that variable names a fresh 32-digit token and an absolute path to a regular file that holds the same token. A leftover, empty or made-up value leaves the wait on, and so does a relative path, a symbolic link, a different token or a file that is gone. The template's fault replay writes such a file for each replay and deletes it afterwards. In a generated repository nothing writes one, so the wait behaves as before.

Action: Run Template upgrade to take the updated preload. Nothing else changes.
