---
"bun-typescript-template": patch
---

A strict Test run (`CI=true`) on macOS no longer fails on folders that macOS makes for its own services. On a fresh Mac, about 35 services each make a folder such as `com.apple.tipsd` in the user's temp folder while the tests run, and the leftover check blamed the tests. It now ignores a folder there named `com.apple.` and a service name, or `betaenrollmentagent`, and only on macOS. A file, a similar name, or a folder in `STATE_TEST_DIR` is still refused. In a Workspace the same change is in `packages/test-support/src/test-run.ts`.

Action: None.
