---
"bun-typescript-template": minor
---

A Workspace repository's Bootstrap writes the template's workspace Kernel lockfile (`generated-repository/workspace/bun.lock`) for its Front door package, so `bun install --frozen-lockfile` installs exactly what the template proved and `bun run check` passes with no plain install between. The Kernel trial installs the workspace layout to write it, a Pin move rewrites both Kernel lockfiles on the same commit, and the Release-age wait monitors it beside the other lockfiles.

Action: None for a one-package repository; its Bootstrap output and Kernel lockfile are unchanged. A Workspace repository Bootstrapped before this change can run `bun install` once to write its own `bun.lock`.
