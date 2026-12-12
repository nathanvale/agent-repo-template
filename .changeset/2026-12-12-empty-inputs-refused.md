---
"bun-typescript-template": minor
---

Small gates no longer give one fixed answer when their input is empty or cannot be verified. The Hosted check uploads its JUnit report with `if-no-files-found: warn`, so a pull request whose diff selects no test task passes; a test run that starts and writes no report still fails through the Test run's own refusal. The names check refuses a `GIT_INDEX_FILE` it cannot verify (git hangs, no git folder, a missing index, or an index outside the git folder) instead of checking the default index, so a commit made with an index outside `.git` is now refused. `repo-settings` refuses a Hosted check workflow whose jobs and matrix rows expand to no required check. `check:toolchain` judges every bun row that `mise lock --check` reports, so a `mise.lock` missing a row mise expands from the locked platforms (such as `linux-x64-musl`) now fails.

Action: Run Template upgrade to take the new Hosted check upload setting and the updated scripts. If `check:toolchain` then reports a missing `mise.lock` platform, run `mise lock bun --platform linux-x64,linux-arm64,macos-arm64` and commit the lock. If a commit is refused for its `GIT_INDEX_FILE`, unset it or point it at an index inside `.git`.
