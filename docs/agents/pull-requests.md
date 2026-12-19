# Pull Requests

- Run the `code-review` skill on the branch before opening the pull
  request, with the review done by a different model from the one that wrote
  the code: a Monash Claude Sonnet 5.5 worker, started with `monash spawn
  --agent claude --model claude-sonnet-5-5` (or `monash-foundry launch
  --model claude-sonnet-5-5 --agent claude` when Herdr is not running). Fix
  what it finds.
- Include a later `Action:` line on every `major` changeset;
  on a branch that changes a gated path the gate refuses one without it, and
  the test job catches the rest. See
  [.changeset/README.md](../../.changeset/README.md).
- Open the pull request when it is ready for the review bots to look at,
  never as a draft.
- Write its body with the `pr` skill.
- The pull request template (`.github/pull_request_template.md`, copied from `generated-repository/github-templates/pull_request_template.md`) places `Closes #<ticket number>` and the quoted acceptance criteria above the `pr` skill's template block at mattpocock-skills 1.3.2 so reviewers that cannot open issues still have them; when the skill changes, update the block below it to match and keep those lines.
- Keep every `##` section of that template, in its order, with the **Door:** and **Blast Radius:** labels, and replace each `<placeholder>`: `commits message --from-env` refuses a body that drops one.
- Fill in the ticket line so reviewers and CodeRabbit read the linked ticket and its acceptance criteria. On a line of its own, write `Closes #N`, `Part of #N` (the pull request does not finish the ticket) or `No ticket: <reason>`.
- Drive the open pull request with the Babysit playbook in pstack's
  `poteto-mode` skill.
- Bring the branch up to date by fetching `origin` and merging `origin/main` into it. Never rebase or
  force-push.
- Push over HTTPS, not SSH.
- Request Copilot at
  most three times per pull request. Use Balanced effort only for pull
  requests that change process, git or CI plumbing, and record it in the
  merge record; the repository default stays at Lite. Keep `review_on_push`
  and `review_draft_pull_requests` off in the ruleset. While Copilot has no
  review quota, its missing review does not hold the merge and adds no other
  review in its place; the merge record says Copilot did not review.
- Only the pull request's author pushes to its branch. Never use "Fix with
  Copilot", "Add to batch", or CodeRabbit's "Fix comments".
- CodeRabbit first review: after the first push, confirm its check ran. If it
  is absent or shows "Review paused", post `@coderabbitai review` as a whole
  comment.
- After each fix batch, post `@coderabbitai review` once.
- Review rate limited: post `@coderabbitai rate limit`, wait, then post
  `@coderabbitai review`.
- Chat rate limited ("Rate Limit Exceeded" on a reply): the reply is neither
  processed nor queued, so wait out the stated time and send it again.
- Reply to each CodeRabbit thread with the fix commit and the rule behind it.
  When the finding does not hold, reply with why no change is needed. CodeRabbit
  decides whether to record a learning; when one is wanted, look for its
  "Learnings Added" section in its answer.
- Use its "Prompt for AI agents" block as the fix brief, and check each
  finding against current code.
- Never post `@coderabbitai autofix`, `fix comments`, `simplify`, `fix-ci`,
  `resolve merge conflict`, or a top-level `@coderabbitai resolve`.
- Answer every review thread. Sweep by class: after fixing a finding, search
  the whole diff for the same pattern before the next push or review
  request. Commit each fix, then run the
  [repo-gardener](../../.agents/skills/repo-gardener/SKILL.md) Sow job on
  a clean tree for each finding about code, tests, check commands, or
  gates. Commit what Sow writes. Route instruction wording to the
  document's owner. Push the fixes as one batch.
- Only the coordinator merges, using squash merge only (`gh pr merge <n> --squash --match-head-commit <sha>`), when all of these hold:
  every required hosted check is green at the current head; no review
  thread is open; an agent that did not write the pull request, on a different model
  (a Monash Claude Sonnet 5.5 worker), has checked it against its acceptance and passed
  it at the current head, or such an agent, one that did not write those
  commits, has rechecked every commit after the checked head; and it changes no README design,
  layout, structure or length, no version, tag, release or publication, and
  needs no admin bypass. Any other pull request waits for the operator.
  After merging, sync local `main`:
  if any worktree (including the main checkout) has `main` checked out,
  preserve uncommitted changes and clean that checkout before running
  `git pull --ff-only origin main`; run `git fetch origin main:main` only when
  no worktree has `main` checked out so subsequent branches and local checks
  read the merged commit.
- The pull request title must follow the commit rules: start with a conventional commit type (such as `feat:`, `fix:`, `chore:` or `docs:`) and carry no em or en dashes outside backticks in the title or body.

## Greptile

The coordinator keeps the review ledger and the month's credit count outside this repository; an agent asks the coordinator or the repository owner before requesting a Greptile review.

- **When to ask:** `@greptileai review` only on a complex pull request (core code, git, process or CI plumbing, or many files), once, plus once after the last fix batch.
- **Tier:** Base only, never Plus or Apex.
- **Budget:** check the month's credit total first, and stop at 50.
- **Ledger:** record each ask in the coordination ledger with credits, findings, real findings and findings Copilot and CodeRabbit did not raise.
- **Never use:** "Fix with your Agent" or auto-approve.
