---
"bun-typescript-template": minor
---

A Workspace repository's Hosted check uploads every package's JUnit report (`**/.test-results/junit.xml`), since each package's tests write their report in that package's folder. The workflow is an Overlay copy of the one-package workflow, which stays unchanged.

Action: None for a one-package repository; its Hosted check is unchanged.
