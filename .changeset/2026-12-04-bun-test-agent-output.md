---
"bun-typescript-template": minor
---

Configure Bun test output for agents in the template and generated repositories: print failures only, hold passing test body console output and replay it only on failure, write lcov coverage to `.coverage/lcov.info`, add `test:quick` (`--bail=3`), move `generated-repository/**` into `bunfig.toml` `pathIgnorePatterns`, write JUnit reports to `.test-results/junit.xml` under CI, cache `.coverage/**` and `.test-results/**` in Turborepo, and upload JUnit artifacts from the Hosted check.
