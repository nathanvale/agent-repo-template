import {
  agentSkillsBlockName,
  checkRoutesBlockName,
  domainDocsBlockName,
  issueTrackerBlockName,
  namingRoutesBlockName,
  pullRequestRulesBlockName,
  supportTrackerBlockName,
  triageLabelsBlockName,
  pullRequestsBlockName,
  upgradeRoutesBlockName,
} from "../../scripts/check-standards-block.ts";
import { endMarker, startBlockMarker } from "../../scripts/marked-block.ts";

const turborepoBlockName = "turborepo-agent-rules";

export function blockNote(extra = ""): string {
  return `Bootstrap wrote this block, and the Template upgrade rewrites it; a check refuses a hand edit inside it. Write this repository's own lines above or below it.${extra}`;
}

function blockOf(name: string, lines: readonly string[]): string {
  return [startBlockMarker(name), ...lines, endMarker(name)].join("\n");
}

export function checkRoutesBlock(): string {
  return blockOf(checkRoutesBlockName, [
    "",
    "## Check routes",
    "",
    "- Apply safe lint fixes: `bunx eslint . --fix --fix-type layout,suggestion` (never `problem` fixes); preview with `--fix-dry-run -f json`.",
    "- Before adding a file: `bunx fallow guard --format json --quiet <path>` names the architecture zone and rules that apply to it.",
    '- Opening a pull request: run `bunx fallow decision-surface --base origin/main --format json --quiet` and write its questions in the Decision section of the body, headed "Decisions in this change".',
    "",
  ]);
}

export function namingRoutesBlock(): string {
  return blockOf(namingRoutesBlockName, [
    "",
    "## Naming routes",
    "",
    "- While designing, run `domain-modeling`: it finds the terms and records them in `GLOSSARY.md`.",
    "- To structure or audit the glossary (one preferred term per concept, synonyms on _Avoid_), run `taxonomy-design`.",
    "",
  ]);
}

export function upgradeRoutesBlock(): string {
  return blockOf(upgradeRoutesBlockName, [
    "",
    "## Template upgrades",
    "",
    "`.template.json` is this repository's stamp: the template commit it was made from (`templateRevision`), the records of the template's Marked blocks, and the hash of each Markdown file Bootstrap wrote (`templateFilesSha256`). A Template upgrade reads it from the committed HEAD and rewrites it, so never edit it by hand.",
    "",
    "Take a Template upgrade from a checkout of the template (nathanvale/agent-repo-template), not from here, with PATH set to this repository's folder. Preview first, then apply onto a branch:",
    "",
    "```sh",
    "bun run upgrade plan --repository PATH",
    "bun run upgrade apply --repository PATH",
    "```",
    "",
    "The template's `docs/template-upgrade.md` is the guide. A Template upgrade does not move the kernel Pin; `bun run pin:move <kernel commit> --repository PATH`, also from the template checkout, does.",
    "",
  ]);
}

export function agentSkillsBlock(): string {
  return blockOf(agentSkillsBlockName, [
    "",
    "## Agent skills",
    "",
    "### Issue tracker",
    "",
    "Issues, specs, tickets and labels live in GitHub Issues on this repository. See [issue-tracker.md](docs/agents/issue-tracker.md).",
    "",
    "- Wayfinder map, frontier or claim: see [Wayfinding operations](docs/agents/issue-tracker.md#wayfinding-operations).",
    "- Problem found outside your task (defect, weak test, stale doc, missing gate), here or upstream in the kernel or template: see [support-tracker.md](docs/agents/support-tracker.md).",
    "",
    "### Triage labels",
    "",
    "Each triage role named by a skill uses its own label. See [triage-labels.md](docs/agents/triage-labels.md).",
    "",
    "### Domain docs",
    "",
    "[GLOSSARY-MAP.md](GLOSSARY-MAP.md) names the glossary that owns each word, starting with `GLOSSARY.md`, and `docs/adr/`, when it exists, holds the decision records. Read them before exploring an area. See [domain.md](docs/agents/domain.md).",
    "",
  ]);
}

export function pullRequestsBlock(): string {
  return blockOf(pullRequestsBlockName, [
    "",
    "## Pull requests",
    "",
    "- For opening, reviewing, or merging a pull request, follow the [pull request workflow](docs/agents/pull-requests.md).",
    "",
  ]);
}

export function issueTrackerBlock(): string {
  return blockOf(issueTrackerBlockName, [
    "",
    blockNote(),
    "",
    "Specs, tickets and Wayfinder maps are GitHub issues; keep them out of the repository's files. Use `gh` for every operation. Labels are in [triage-labels.md](triage-labels.md); a problem met outside a task follows [support-tracker.md](support-tracker.md).",
    "",
    "## Commands",
    "",
    "- **Open blockers**: `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`.",
    "- **Close**: `gh issue comment <n> --body-file <file>`, then `gh issue close <n>`. On an issue that is already closed, `gh issue close <n> --comment <text>` drops the comment and still exits 0, so comment first.",
    "",
    'A skill that says "publish to the issue tracker" means create an issue; "fetch the relevant ticket" means read it.',
    "",
    "## Pull requests",
    "",
    "**PRs as a request surface: no.** `/triage` reads this flag; pull requests carry changes, not requests. Opening, reviewing and merging one follows the [pull request workflow](pull-requests.md).",
    "",
    "## Wayfinding operations",
    "",
    "Used by `/wayfinder`. A **map** is one issue; its **tickets** are sub-issues.",
    "",
    "- **Map**: labelled `wayfinder:map`; the `wayfinder` skill owns its body.",
    "- **Ticket**: a sub-issue of the map, labelled `wayfinder:<type>` (`task`, `research`, `prototype` or `grilling`).",
    "- **Frontier**: from `gh issue view <map> --json subIssues`, the open sub-issues with zero open blockers and no assignee; the first in map order wins.",
    "- **Claim**: `gh issue edit <n> --add-assignee @me`, the session's first write.",
    "- **Resolve**: comment the answer, close the ticket, then add a one-line gist and link to the map's Decisions so far.",
    "",
  ]);
}

export function supportTrackerBlock(): string {
  return blockOf(supportTrackerBlockName, [
    "",
    blockNote(),
    "",
    "A support issue records a defect, weak test, stale doc or missing gate met outside a task, so it outlives the session. File one when a kernel or template command's output asks for it, or when the repository owner asks; the task keeps its own scope.",
    "",
    "1. **Owner.** A fault in the kernel package: file **upstream** in `nathanvale/agent-cli-kernel`. A fault every repository made from the template would have, in the template's tooling (the files it copies into `scripts/`, `config/`, `.githooks/` and `.github/workflows/`, the test runner and its preload): file **upstream** in `nathanvale/agent-repo-template`. A fault in this repository's own code, tests, docs or words, including files the template first seeded: file in this repository.",
    '2. **Search.** `gh issue list --repo <owner/repo> --state all --search "<words>"`. An open match gets your new evidence as a comment; a closed match gets a comment only when your evidence is new.',
    "3. **Body.** What you saw; the command or `file:line` that shows it; traced or guess; the smallest fix; the gate that would hold it; `Related: #<n>` for an open map, spec or ticket it touches. Keep it to repository facts: no secret, token, personal path or personal data.",
    '4. **File.** `gh issue create --repo <owner/repo> --title "<glossary words>" --body-file <file> --label needs-triage,<bug|enhancement>` (`bug` for a defect; `enhancement` for a weak test, stale doc or missing gate). Where the target lacks a label, file without it and say so in the body.',
    "5. **Report.** Name the issue in your report. The repository owner triages it: promotion to `ready-for-agent` and attaching it to a map or spec are theirs.",
    "",
    "A subagent returns the drafted title and body to the session that started it; that session files it.",
    "",
  ]);
}

export function triageLabelsBlock(): string {
  return blockOf(triageLabelsBlockName, [
    "",
    blockNote(" List any label of this repository's own outside it."),
    "",
    "The engineering skills name five triage roles. Each role's label is the role's own name. A spec ticket or support issue also carries one category: `bug` or `enhancement`. A Wayfinder map and its tickets carry only their `wayfinder:` label.",
    "",
    "| Label             | Meaning                                          |",
    "| ----------------- | ------------------------------------------------ |",
    "| `needs-triage`    | The repository owner evaluates it next           |",
    "| `needs-info`      | Waiting on the reporter for more information     |",
    "| `ready-for-agent` | Fully specified; an agent can build it unwatched |",
    "| `ready-for-human` | A person builds or decides it                    |",
    "| `wontfix`         | Closed without action                            |",
    "",
  ]);
}

export function domainDocsBlock(): string {
  return blockOf(domainDocsBlockName, [
    "",
    blockNote(),
    "",
    "Read the repository's words and decisions before exploring the code, so your names and proposals match them.",
    "",
    "- **Words**: start at [GLOSSARY-MAP.md](../../GLOSSARY-MAP.md). It names the glossary that owns each word. [GLOSSARY.md](../../GLOSSARY.md) owns this repository's own words. Read every glossary the map lists for your topic.",
    "- **Decisions**: `docs/adr/`, when it exists, holds the decision records, one file each. Read each record that touches the area you will change.",
    "- **Conflict**: when your change contradicts a decision record, name the record and your reason, for example: _Contradicts ADR 0001 (its title), because..._",
    "- **Gap**: a concept with no glossary word is invented language or a real gap. Run `domain-modeling` to record it.",
    "",
  ]);
}

export function pullRequestRulesBlock(): string {
  return blockOf(pullRequestRulesBlockName, [
    "",
    blockNote(
      " Who reviews, which review bots run and when to ask them belong outside it.",
    ),
    "",
    "## Shared rules",
    "",
    "- Open a pull request only when the work is ready for review, and never as a draft: review bots skip drafts.",
    "- The title follows the commit rules: it starts with a conventional commit type (such as `feat:`, `fix:`, `chore:` or `docs:`), and neither the title nor the body carries an em or en dash outside backticks.",
    "- Write the body's Decision section as the Check routes in [AGENTS.md](../../AGENTS.md) say.",
    "- Bring the branch up to date by fetching `origin` and merging `origin/main` into it. Never rebase the branch or force-push.",
    "- Merge with a method the repository's settings allow (read them with `gh repo view --json mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed`), at the reviewed head: `gh pr merge <n> --<method> --match-head-commit <sha>`. Never merge with `--admin` or past a required check or review.",
    "",
  ]);
}

export function turborepoBlock(): string {
  return blockOf(turborepoBlockName, [
    "",
    "# This is NOT the Turborepo you know",
    "",
    "Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p \"require.resolve('turbo/package.json')\"` from a workspace that depends on `turbo`.",
    "",
    "Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.",
    "",
    'This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": true` in the root `turbo.json` or `turbo.jsonc` to opt in; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.',
  ]);
}
