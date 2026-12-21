---
"bun-typescript-template": patch
---

`check:in-process-functions` now builds each report repair from the report it read. Before this, a missing, malformed or incomplete `--report <path>` was answered with "remove .coverage and run bun run test", which never rewrites that file. The check also refuses a blank value, such as `--record --reason " "`, instead of writing entries with no reason.

Action: None.
