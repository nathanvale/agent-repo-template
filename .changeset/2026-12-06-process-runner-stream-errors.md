---
"bun-typescript-template": major
---

Reported process runner stream read errors as a tagged outcome with partial output, and waited boundedly for output streams to close on stop or timeout.

Action: narrow `Finished` on `kind` before reading `exitCode`, `signalCode`, or `timedOut` (for example, check `finished.kind === "exited"` before reading exit fields, and handle `finished.kind === "stream-error"` with `streamErrorMessage(finished)`).
