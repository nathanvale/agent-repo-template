---
"bun-typescript-template": minor
---

Fallow 3.52.0 refuses a weakened test or a new suppression in `bun run check` and the Hosted check, which now run `fallow audit` against the merge base with `origin/main` (with no `origin/main` it compares with HEAD and says so in one line). Every Fallow baseline and the file-size list move into one committed `recorded-hits/` folder, and `bun run check` also fails when a fixed finding keeps its entry. The commit hook audits the staged tree against the merge base, a nightly workflow reports the mutants no test kills, the Doctor warns when the `.fallow` cache is above 512 MB or unreadable, and the pull request template asks for a Decision section. A Template upgrade moves a repository's own lists into `recorded-hits/`.
