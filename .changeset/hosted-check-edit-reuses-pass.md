---
"bun-typescript-template": minor
---

Made a pull request title or body edit cheap in the Hosted check. An edit used to cancel the live run and start every test again. It now waits for the live run, checks the new title, and reuses that run's test result when it passed on exactly the same base and head commits in the same week. A push, a moved base, a new week or a rerun by hand still runs every test.

Action: None. Generated repositories take the new `.github/workflows/ci.yml` on the next Template upgrade.
