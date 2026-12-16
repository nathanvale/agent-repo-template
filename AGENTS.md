# Bun TypeScript Template

## Before work

- Branch new worktrees from `origin/main`.
- For the installed kernel, the Pin or `pin:move`, use
  [kernel-work](.agents/skills/kernel-work/SKILL.md).
- Use the [repo gardener](.agents/skills/repo-gardener/SKILL.md) skill for
  an operator correction, review finding, rule row that needs a gate,
  unused guidance, or a name the names check refuses.

## Authority

- For CLI kernel behaviour, read the [CLI kernel authority](docs/agents/cli-kernel.md).
- Before naming a file, folder, symbol, test, or commit, look in the glossary
  first ([glossary map](GLOSSARY-MAP.md)); if it has a word for this, use it.

## Coordination context

- When CLI kernel work needs a private record, find its
  [planning record owner](docs/agents/cli-kernel.md#coordination-context).

## Checks

- For a test area, the full suite, timing-sensitive tests, or a failed
  hosted check, use the [test and hosted check guidance](docs/agents/README.md#checks).
- Review a diff against the rule rows in [CODING_STANDARDS.md](CODING_STANDARDS.md) and the glossary.

## Kernel skills

`agent-cli-kernel` ships two full skills inside `node_modules/agent-cli-kernel/skills/`, pointed to from `.agents/skills/`:

- Before changing command source (`src/cli.ts` or a command folder under `src/`), read [the authoring skill](.agents/skills/agent-cli-kernel/SKILL.md), which sends you to `node_modules/agent-cli-kernel/skills/agent-cli-kernel/SKILL.md`.
- Before claiming a command works, or when a run fails, read [verify-cli](.agents/skills/verify-cli/SKILL.md), which sends you to `node_modules/agent-cli-kernel/skills/verify-cli/SKILL.md`. Run the external verifier against the front door:
  - `bun node_modules/agent-cli-kernel/skills/verify-cli/verify.ts ready src/cli.ts`
  - `bun node_modules/agent-cli-kernel/skills/verify-cli/verify.ts sweep src/cli.ts`

## Agent skills

### Issue tracker

Issues, specs, tickets and labels live in GitHub Issues on this repository. See [issue-tracker.md](docs/agents/issue-tracker.md).

- Wayfinder map, frontier or claim: see [Wayfinding operations](docs/agents/issue-tracker.md#wayfinding-operations).
- Problem found outside your task (defect, weak test, stale doc, missing gate), here or upstream in the kernel or template: see [support-tracker.md](docs/agents/support-tracker.md).

### Triage labels

Each triage role named by a skill uses its own label. See [triage-labels.md](docs/agents/triage-labels.md).

### Domain docs

Multi-context: [GLOSSARY-MAP.md](GLOSSARY-MAP.md) names the glossary that owns each word, starting with `GLOSSARY.md`, and `docs/adr/` holds the decision records. Read them before exploring an area. See [domain.md](docs/agents/domain.md).

## Pull requests

- For opening, reviewing, or merging a pull request, follow the
  [pull request workflow](docs/agents/pull-requests.md).

<!-- BEGIN:agent-repo-template-check-routes -->

## Check routes

- Apply safe lint fixes: `bunx eslint . --fix --fix-type layout,suggestion` (never `problem` fixes); preview with `--fix-dry-run -f json`.
- Before adding a file: `bunx fallow guard --format json --quiet <path>` names the architecture zone and rules that apply to it.
- Opening a pull request: run `bunx fallow decision-surface --base origin/main --format json --quiet` and write its questions in the Decision section of the body, headed "Decisions in this change".

<!-- END:agent-repo-template-check-routes -->

<!-- BEGIN:agent-repo-template-naming-routes -->

## Naming routes

- While designing, run `domain-modeling`: it finds the terms and records them in `GLOSSARY.md`.
- To structure or audit the glossary (one preferred term per concept, synonyms on _Avoid_), run `taxonomy-design`.

<!-- END:agent-repo-template-naming-routes -->

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": true` in the root `turbo.json` or `turbo.jsonc` to opt in; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
