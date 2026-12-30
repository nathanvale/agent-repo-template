---
"bun-typescript-template": minor
---

`check:in-process-functions` no longer refuses a Template upgrade because of the template's own files. Those files' tests stay in the template, so a repository's coverage report misses them or shows them partly run, and a first upgrade with an empty `recorded-hits/in-process-functions.json` was refused. A changed file listed under `templateOwnedPaths` now passes when it matches its recorded hash and the template's `main` ships exactly that file to that path, at the repository's `templateRevision`, and judges it with its own check. The check asks GitHub for that only when a listed file would otherwise be refused. An edited template-owned file is still refused, also when its recorded hash was changed with it, and a repository's own files are judged as before.

Action: Run Template upgrade. No recorded entry is needed for the template's files. The check needs network access to `github.com` during an upgrade; without it, it judges those files in the repository as before.
