# CLI Kernel Authority

These sources define the command contract the CLI kernel implements.

- Frozen Command Contract 3 text: `agent-engineering-pilot` repository,
  skill `agent-cli-design`, `references/contract-3/`. Cite it by that path.
  Read it at published commit `648f93275717d5b031dd4bb4fc67f80cd9940383`.
- Accepted identity: commit `5693651d19c6fba2430c904688e583266dbe58a0`,
  manifest `c162c9850ca506fd839ce36b2b1a8172f064516b0f229dd34a5678b366b02b9d`.
  A path redaction rewrote that history, so the commit is unpublished;
  `references/contract-3/redaction-2026-11-16.md` on that repository's
  `codex/contract-3-foundation` branch maps each frozen commit to its
  published one and lists the two files that differ.
- Preserve the behaviour at an accepted decision cited in code or tests.
  Each settles a point the frozen text leaves open. Cite the
  decision by its id, as the nearby code does, and consult
  the MAG-98 findings ledger under [Coordination context](#coordination-context).

## The kernel repository in tests

- Keep the sibling kernel repository's `main` branch synced with `origin/main` (clean any checkout
  holding `main` and run `git pull --ff-only origin main`, or run
  `git fetch origin main:main` when no worktree has `main` checked out) before
  running local Pin verification or a Pin move so reachable-commit runs do not
  read a stale `main`.
- From a worktree of the template, fault replay's included, the tests find
  it beside the main checkout.
- The tests' `siblingKernel` helper never reads the kernel cache: with no
  clone named or beside the template, it refuses with
  `kernel_repository_missing`.
- With no clone named or beside the template, the whole suite leaves the
  kernel cache untouched. To check that, run `bun run test` from such a clone
  with `KERNEL_REPOSITORY` unset, `XDG_CACHE_HOME` at an empty folder and
  `GIT_ALLOW_PROTOCOL=file`: the tests that need a kernel fail with
  `kernel_repository_missing`, and no `my-agent-dojo` folder appears.
- Bootstrap, a Template upgrade and `bun run upgrade-gate` fall back to the
  kernel cache at
  `$XDG_CACHE_HOME/my-agent-dojo/bun-typescript-template/agent-cli-kernel.git`
  (or under `~/.cache`), cloned from the pin's remote. The pin move, Pin
  verification and the kernel trial do not. The lookup order is in
  [Template upgrade](../template-upgrade.md#where-the-kernel-repository-comes-from).

## The template's pin

- The kernel's glossary defines Pin.

## Moving the pin and reading the kernel

- A pin move needs a passed kernel trial. When the pin names a kernel branch,
  the new commit must be reachable from it.
- The kernel reader reads the kernel's files from git objects at one commit,
  never from a working tree.

## Coordination context

These private planning records live outside this repository. Your task brief
supplies the parts your task may use. If your task needs a record that the
brief does not supply, report it as missing context with its identity and
planning record owner from this list.

- Foundation specification and Contract 3 decision record, in the
  `my-second-brain-playground` repository:
  `projects/cli-design-skill/specs/contract-3-foundation.md` and
  `projects/cli-design-skill/contract-3-decision-log.md`. Owner: Linear
  MAG-98.
- Scope, open findings, and accepted decisions: Linear MAG-98 and its findings
  ledger. Owner: Linear MAG-98.
- Shared vocabulary: "Agent ecosystem glossary (living)" in Linear. Owner:
  Engineering, through Linear MAG-64.
