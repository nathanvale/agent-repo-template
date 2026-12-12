# git-spawn-environment

A `git` spawn in `src/`, `scripts/` or `tests/` must pass an `env` that comes from the stripped environment helper in `scripts/git-environment.ts`: `gitEnvironment(process.env)`, `withoutRepositoryLocation(process.env)` or `stagedEnvironment(root, env)`. A spawn is a `Bun.spawn`, `Bun.spawnSync`, `startChild`, `startChildSession` or `spawnBounded` call whose first argument is an array literal starting with `"git"`. The rule refuses a `Bun.spawn` or `Bun.spawnSync` that passes no `env`, and any of them that passes `process.env` (or its Bun alias `Bun.env`) or spreads an environment that did not come from a helper. `startChild` and its wrappers strip the repository location themselves when no `env` is given.

An `env` built only from named keys, such as `{ PATH: process.env.PATH }`, passes, because it carries no repository location. An `env` read from a parameter or another object's property passes too: the caller that built it owns the choice.

## Why

A hook, a `git rebase --exec` or a worktree command runs its children with `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_PREFIX` and the like set. A `git` child that inherits them reads or writes the caller's repository, not the one its `cwd` names. The helper removes them and adds the git hardening settings.

## Bad

```ts
Bun.spawnSync(["git", "status"], { cwd: root });
```

```ts
Bun.spawnSync(["git", "status"], { cwd: root, env: process.env });
```

```ts
Bun.spawnSync(["git", "status"], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
```

## Good

```ts
import { gitEnvironment } from "./git-environment.ts";

Bun.spawnSync(["git", "status"], { cwd: root, env: gitEnvironment(process.env) });
```
