# Pull Requests

- Run the `code-review` skill on the branch before opening the pull
  request, with the review done by a different model from the one that wrote
  the code: a Monash Sol 6.1 worker started with `monash-worker`. Fix what it
  finds.
- Add a changeset under `.changeset/` when a pull request changes a gated path
  (`generated-repository/**`, the copied lint rule files in `config/`,
  `tests/support/loopback-connect-probe.ts`,
  `tests/support/test-folder.ts`, `tests/support/test-run-folder.ts`,
  `scripts/test-run.ts`, `kernel-pin.json`, `src/shared/recipe.ts`,
  `src/bootstrap/bootstrap.ts`, `src/bootstrap/arguments.ts`,
  `src/shared/token-substitution.ts`, or `src/pin/pin.ts`): run
  `bun run --bun changeset add --minor bun-typescript-template -m "<summary>"`
  (or `--empty` when there is no consumer effect), include a later `Action:`
  line on every `major` changeset, and run `bun run check:changesets`. See
  [.changeset/README.md](../../.changeset/README.md).
- Open the pull request ready for review, never as a draft.
- Write its body with the `pr` skill.
- The pull request template (`.github/pull_request_template.md`, copied from `generated-repository/github-templates/pull_request_template.md`) places `Closes #<ticket number>` and the quoted acceptance criteria above the `pr` skill's template block at mattpocock-skills 1.3.2 so reviewers that cannot open issues still have them; when the skill changes, update the block below it to match and keep those lines.
- Fill in the ticket line so reviewers and CodeRabbit read the linked ticket and its acceptance criteria. On a line of its own, write `Closes #N`, `Part of #N` (the pull request does not finish the ticket) or `No ticket: <reason>`.
- Drive the open pull request with the Babysit playbook in pstack's
  `poteto-mode` skill.
- Bring the branch up to date by fetching `origin` and merging `origin/main` into it. Never rebase or
  force-push.
- Push over HTTPS, not SSH: the pre-push fault replay can outlive an idle SSH
  connection, while HTTPS connects after the hook finishes. Run
  `bun run doctor` for the repair command when `origin` pushes over SSH.
- Copilot reviews each pull request once when it opens. Request Copilot at
  most three times per pull request. Use Balanced effort only for pull
  requests that change process, git or CI plumbing, and record it in the
  merge record; the repository default stays at Lite. Keep `review_on_push`
  and `review_draft_pull_requests` off in the ruleset. While Copilot has no
  review quota, add one review in its place before merge: a fresh Fable 5.2
  agent for a complex pull request, or one more Sol 6.1 worker for any
  other. Ask the coordinator before dropping that review once the quota
  returns.
  Canary result (pull request 288, first Copilot review): inconclusive. Copilot
  echoed neither canary token and cited no rule ID. It named an acceptance
  criterion quoted in the pull request body. Whether it opened issue #283 is not
  shown. A canary that asks for a mention in a summary is easy to skip. For the
  next proof, place a distinct, visible canary in each input (`AGENTS.md`,
  `.github/copilot-instructions.md`, and only in the linked issue's body), each
  asking for a different marker at the start of every review comment so the
  markers show which inputs Copilot read, and check the first template pull
  request after merge where Copilot raises a rule finding.
- Only the pull request's author pushes to its branch. Never use "Fix with
  Copilot", "Add to batch", or CodeRabbit's "Fix comments".
- CodeRabbit first review: after the first push, confirm its check ran. If it
  is absent or shows "Review paused", post `@coderabbitai review` as a whole
  comment.
- After each fix batch, post `@coderabbitai review` once.
- "Skipped - Review paused" is the auto-pause setting, not a quota or an
  error.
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
  (a Monash Sol 6.1 worker), has checked it against its acceptance and passed
  it at the current head, or such an agent, one that did not write those
  commits, has rechecked every commit after the checked head; and it changes no README design,
  layout, structure or length, no version, tag, release or publication, and
  needs no admin bypass. Any other pull request waits for the operator.
  GitHub protects `main` from direct pushes. After merging, sync local `main`:
  if any worktree (including the main checkout) has `main` checked out,
  preserve uncommitted changes and clean that checkout before running
  `git pull --ff-only origin main`; run `git fetch origin main:main` only when
  no worktree has `main` checked out so subsequent branches and local checks
  read the merged commit.
- The pull request title is the squash commit subject (and its body is the squash commit body), so the title must follow the commit rules: start with a conventional commit type (such as `feat:`, `fix:`, `chore:` or `docs:`) and carry no em or en dashes outside backticks in the title or body. Merging `main` into a branch stays allowed.

## Greptile

The coordinator keeps the review ledger and the month's credit count outside this repository; an agent asks the coordinator or the repository owner before requesting a Greptile review.

- **When to ask:** `@greptileai review` only on a complex pull request (core code, git, process or CI plumbing, or many files), once, plus once after the last fix batch.
- **Tier:** Base only, never Plus or Apex.
- **Budget:** check the month's credit total first, and stop at 50.
- **Ledger:** record each ask in the coordination ledger with credits, findings, real findings and findings Copilot and CodeRabbit did not raise.
- **Never use:** "Fix with your Agent" or auto-approve.

## Release

Cut a version pull request on a branch:

1. Check `.changeset/*.md` other than `README.md` first: if none exist, or every pending changeset is empty (no package in its front matter), there is nothing to release; stop here instead of cutting an empty version pull request. Otherwise run `bun run --bun changeset version`; any non-zero exit is a failure to report, never "nothing to release".
2. Add an empty changeset so the branch's own changeset check passes: `bun run --bun changeset add --empty`.
3. Stage `package.json`, `CHANGELOG.md`, the removed `.changeset/*.md` files and the new empty changeset with explicit paths, commit, run `bun run check:changesets`, and open a pull request for the repository owner to merge. Version pull requests only update files; never publish or tag.

One-time backfill, only for a repository that adopted Changesets after its first pull requests and whose `CHANGELOG.md` has no `## Earlier changes` heading. `agent-gates` is a devDependency from `github:nathanvale/agent-gates`: run `bun node_modules/agent-gates/src/cli.ts changelog backfill --pull-requests <file> --changelog CHANGELOG.md --package bun-typescript-template --changesets-from <n> --json`, confirm `.result.data.changelog` has one `## Earlier changes` heading, and write it to `CHANGELOG.md`.
