---
"bun-typescript-template": minor
---

Made a pull request title or body edit cheap in the Hosted check. An edit used to cancel the live run and start every test again. It now waits for the live run, checks the new title, and reuses that run's test result when the newest run on exactly the same base and head commits in the same week passed. A later run of the same commits that fails, or ends with no verdict, withdraws an earlier pass. A push, a moved base, a new week or a rerun by hand still runs every test.

Action: None. Generated repositories take the new `.github/workflows/ci.yml` on the next Template upgrade.
