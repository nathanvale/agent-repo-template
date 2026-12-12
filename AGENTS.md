# Bun TypeScript Template

## Before work

- Run the doctor with `bun run doctor` and apply any repair it names.
- For the installed kernel, the Pin or `pin:move`, use
  [kernel-work](.agents/skills/kernel-work/SKILL.md). Kernel source lives in
  the `agent-cli-kernel` repository.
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

- Run the names check area with `bun run test:area names-check`.
- For a test area, the full suite, timing-sensitive tests, or a failed
  hosted check, use the [test and hosted check guidance](docs/agents/README.md#checks).
- Review a diff against the rule rows in [CODING_STANDARDS.md](CODING_STANDARDS.md) and the glossary.

## Kernel skills

`agent-cli-kernel` ships two full skills inside `node_modules/agent-cli-kernel/skills/`, pointed to from `.agents/skills/` (verified by `tests/template/pointer-skills/pointer-skills.test.ts`):

- Before changing command source (`src/cli.ts` or a command folder under `src/`), read [the authoring skill](.agents/skills/agent-cli-kernel/SKILL.md), which sends you to `node_modules/agent-cli-kernel/skills/agent-cli-kernel/SKILL.md`.
- Before claiming a command works, or when a run fails, read [verify-cli](.agents/skills/verify-cli/SKILL.md), which sends you to `node_modules/agent-cli-kernel/skills/verify-cli/SKILL.md`. Run the external verifier against the front door:
  - `bun node_modules/agent-cli-kernel/skills/verify-cli/verify.ts ready src/cli.ts`
  - `bun node_modules/agent-cli-kernel/skills/verify-cli/verify.ts sweep src/cli.ts`

## Agent skills

- Issue, spec, ticket or label work on GitHub: read [issue-tracker.md](docs/agents/issue-tracker.md).
- Problem found outside your task (defect, weak test, stale doc, missing gate), here or upstream in the kernel or template: read [support-tracker.md](docs/agents/support-tracker.md).
- Wayfinder map, frontier or claim: read [Wayfinding operations](docs/agents/issue-tracker.md#wayfinding-operations).
- Triage role named by a skill: read [triage-labels.md](docs/agents/triage-labels.md).

## Pull requests

- For opening, reviewing, or merging a pull request, follow the
  [pull request workflow](docs/agents/pull-requests.md).

<!-- BEGIN:agent-repo-template-check-routes -->

## Check routes

- The whole gate: `bun run check`. Types only: `bun check --no-script` (Bun's own type checker, agent-friendly output; without the flag Bun runs this repository's check script instead).
- Edit-time type errors for one file, before saving: TypeScript's language server, `tsc --lsp --stdio`, with pull diagnostics (`textDocument/diagnostic`); your harness's setup starts it; the template does not. Fallback: `bun check --no-script` or `bun run check`.
- What will my change rerun, with reasons, without running it: `bunx turbo query affected --tasks build test --exit-code`. Exit 1 means affected tasks were found, 0 means none, and 2 means an error.
- Where the packages and their tasks are: `bunx turbo ls --output=json`.
- Run only what my change affects: `bunx turbo run build test --affected`.
- Run everything and replay what is unchanged from the cache every worktree shares: `bun run check`.
- Quick loop (stops after 3 failures): `bun run test:quick`; full runs (`bun run check`, Hosted check) never bail.
- Test output: passing test bodies print nothing, not even their `console.log` (hooks still print); coverage goes to `.coverage/lcov.info`; the Hosted check uploads each shard's JUnit report as `test-results-<shard>` (`gh run download <run> -n test-results-1`).
- Apply safe lint fixes: `bunx eslint . --fix --fix-type layout,suggestion` (never `problem` fixes); preview with `--fix-dry-run -f json`.
- Did my change add code problems, weaken a test or add a suppression? `bunx fallow audit --format json --quiet --explain` (changed files only; `bun run check` runs the same audit against the merge base with `origin/main`, and the commit hook runs it on the staged tree).
- Before adding a file: `bunx fallow guard --format json --quiet <path>` names the architecture zone and rules that apply to it.
- Opening a pull request: run `bunx fallow decision-surface --base origin/main --format json --quiet` and write its questions in the Decision section of the body, headed "Decisions in this change".
- Fallow recorded hits live in `recorded-hits/`. `bun run check` fails when a fixed finding keeps its entry (repair: `bunx fallow baselines prune`), and the Hosted check fails a pull request that adds one.
- Why a package is installed: `bun why <package>`.
- Urgent patch inside the 3-day wait: `bun update <package> --minimum-release-age-excludes=<package>` (a plain `bun install` keeps the version `bun.lock` already records).
- Claude Code's Stop hook runs `bun run stop-hook`: it blocks a stop while the affected `build` and `test` tasks fail, and steps aside after three blocked stops in a row. The commit hook and the Hosted check stay the gates for everyone.
- Changes that started and never finished: `bun run pending`.
- Fresh worktree: `bun install --frozen-lockfile && bun run setup`.

<!-- END:agent-repo-template-check-routes -->

<!-- BEGIN:agent-repo-template-naming-routes -->

## Naming routes

- While designing, run `domain-modeling`: it finds the terms and records them in `GLOSSARY.md`.
- To structure or audit the glossary (one preferred term per concept, synonyms on _Avoid_), run `taxonomy-design`.
- Name files, folders and symbols with glossary terms; `bun run test:area names-check` enforces it.

<!-- END:agent-repo-template-naming-routes -->

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": true` in the root `turbo.json` or `turbo.jsonc` to opt in; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
