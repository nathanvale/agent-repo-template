# Issue tracker: GitHub

Specs, tickets and Wayfinder maps for this repository are GitHub issues on this repository; keep them out of its files. Use `gh` for every operation. Labels are in [triage-labels.md](triage-labels.md); a problem met outside a task follows [support-tracker.md](support-tracker.md).

## Commands

- **Create**: `gh issue create [--repo <owner/repo>] --title "..." --body-file <file> [--label <l>] [--parent <n>] [--blocked-by <n>,<n>]`.
- **Read**: `gh issue view <n> --json number,title,body,labels,comments`.
- **List**: `gh issue list --state open --label <l> --json number,title,labels`.
- **Sub-issue**: `gh issue edit <parent> --add-sub-issue <child>`.
- **Blocked by**: `gh issue edit <child> --add-blocked-by <n-or-url>`. A blocker in another repository takes its issue URL. A ticket is unblocked when every blocker is closed.
- **Open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by` (0 means unblocked).
- **Label**: `gh issue edit <n> --add-label <l>` or `--remove-label <l>`.
- **Close**: `gh issue comment <n> --body-file <file>`, then `gh issue close <n>`. On an issue that is already closed, `gh issue close <n> --comment <text>` drops the comment and still exits 0, so comment first.

A skill that says "publish to the issue tracker" means **Create**; "fetch the relevant ticket" means **Read**.

## Pull requests

**PRs as a request surface: no.** `/triage` reads this flag; pull requests here carry changes, not requests. Opening, reviewing and merging one follows the [pull request workflow](pull-requests.md).

## Wayfinding operations

Used by `/wayfinder`. A **map** is one issue; its **tickets** are sub-issues.

- **Map**: labelled `wayfinder:map`; the `wayfinder` skill owns its body.
- **Ticket**: a sub-issue of the map, labelled `wayfinder:<type>` (`task`, `research`, `prototype` or `grilling`).
- **Frontier**: from `gh issue view <map> --json subIssues`, the open sub-issues with zero open blockers and no assignee; the first in map order wins.
- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: comment the answer, close the ticket, then add a one-line gist and link to the map's Decisions so far.
