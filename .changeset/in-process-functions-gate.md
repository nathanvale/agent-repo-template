---
"bun-typescript-template": minor
---

Added `scripts/check-in-process-functions.ts` (`bun run check:in-process-functions`) and a Hosted check step on pull requests that reads `.coverage/lcov.info` and refuses changed source files absent from the report, changed files whose unhit function count exceeds their recorded count in `recorded-hits/in-process-functions.json`, new source files with any unhit function, stale recorded entries, leftover `.lcov.info.*.tmp` files, and missing or malformed reports. On upgrade, run `bun run test` and then `bun run check:in-process-functions -- --record --approved <upgrade pull request>` to generate `recorded-hits/in-process-functions.json` for your repository's existing hits.
