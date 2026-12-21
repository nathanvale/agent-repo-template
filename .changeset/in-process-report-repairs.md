---
"bun-typescript-template": patch
---

`check:in-process-functions` now builds each report repair from the report it read. Before this, every missing, malformed or incomplete report was answered with `bun run test` and `.coverage`, even when `--report <path>` named another file, or when the report was a Workspace package's, whose root has no `test` script. The check also refuses a blank value, such as `--record --reason " "`, instead of writing entries with no reason.

Action: None.
