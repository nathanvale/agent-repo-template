---
"bun-typescript-template": minor
---

`commits message --from-env` now checks a pull request body against the repository's own pull request template (`.github/pull_request_template.md`, or the same file at the root or in `docs/`). A body that drops a `##` section of the template, drops the **Door:** or **Blast Radius:** label the template holds, puts the sections out of the template's order, or keeps a template line with an unfilled `<placeholder>` is refused with rule `template-section`, naming each missing heading. A repository with no template passes with a notice.

Action: none for the template's own sections. A repository that changed its template is checked against its own headings; the rule reaches a generated repository's hosted check once that check passes `PR_BODY` (#525).
