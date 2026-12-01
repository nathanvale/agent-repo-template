---
"bun-typescript-template": patch
---

Bootstrap records local source packet paths under the home folder with `~/` and
accepts that form as input. The next template upgrade rewrites an existing
absolute home path to `~/` without a manual edit. Other absolute paths and
HTTP(S) URLs stay unchanged.
