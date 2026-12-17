---
"bun-typescript-template": patch
---

Template upgrade apply hands the upgrade commit's message and its staged and deleted paths to git on stdin instead of as arguments. The commit message lists every changeset since the base, and on Linux one argument over 128 KiB, or all of them over 2 MiB, stopped apply with `E2BIG: argument list too long`.
