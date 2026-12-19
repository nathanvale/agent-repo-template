---
"bun-typescript-template": minor
---

`repository-settings.json` now declares the repository's issue labels: the five triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`), the five `wayfinder:` labels (`map`, `research`, `prototype`, `grilling`, `task`) and the two category labels every spec ticket and support issue carries (`bug`, `enhancement`). `bun run repo-settings --plan` lists each label it would create or correct, `--apply` creates missing labels and corrects colour, description and name case, and a second plan finds nothing. A label the file does not declare is never deleted: plan names it as kept, and only `--allow-remove-unmanaged-labels` plans and applies removing it.

Action: after the next Template upgrade, run `bun run repo-settings --plan` and read the label lines; a repository that made these labels by hand sees only colour or description drift. Applying is the repository owner's step: `bun run repo-settings --apply`.
