---
"bun-typescript-template": minor
---

The `process-runner-only` lint rule now ships in `config/process-runner-only.mjs`, and generated repositories turn it on. In `src/` and `scripts/` (in a Workspace, the front-door package's `src/`, `scripts/`, `packages/repository-checks/src/` and `packages/test-support/src/`) it refuses `process.exit` and `process.reallyExit` in every form: a direct call, a destructured or aliased member, a computed member, `globalThis.process`, an import from `node:process`, and the function passed on as a value. It also refuses the indirect forms of `Bun.spawn`, `Bun.spawnSync` and Bun Shell outside `scripts/process-runner.ts`. In `tests/` (in a Workspace, `packages/*/tests/`) it refuses the same exits, and a `Bun.spawn` or `Bun.spawnSync` passed `detached: true`, since that group outlives a test that fails before stopping it; a spawn without `detached: true`, such as a bounded `spawnSync`, stays allowed.

Action: A repository that calls `process.exit` or `process.reallyExit` in `src/`, `scripts/` or `tests/`, or starts a detached spawn in a test, turns red on its next Template upgrade. Set `process.exitCode` and return instead of exiting, and start a test's detached child with `startChild` from `scripts/process-runner.ts` (from `@repo/test-support` in a Workspace repository, whose preload sweeps that registry); `bun run lint` names each hit.
