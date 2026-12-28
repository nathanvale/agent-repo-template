---
"bun-typescript-template": patch
---

A strict Test run (`CI=true`) on macOS no longer fails on the folders that macOS makes and protects for its own services. On a fresh Mac, about 35 services each make a folder such as `com.apple.tipsd` in the user's temp folder while the tests run, and the leftover check blamed the tests. It now ignores a folder that carries the flag macOS sets on these, `SF_NOUNLINK`, which only the system can set. A folder that a test makes is still refused, whatever its name. In a Workspace the same change is in `packages/test-support/src/test-run.ts`.

Action: None.
