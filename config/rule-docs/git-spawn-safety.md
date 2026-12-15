# git-spawn-safety

A `git` spawn in `src/` or `scripts/` must set the two git safety settings, `GIT_OPTIONAL_LOCKS` and `GIT_NO_LAZY_FETCH`, in its `env`, and must be bounded. A spawn is a `Bun.spawn`, `Bun.spawnSync`, `startChild`, `startChildSession`, `spawnBounded` or `runProcess` call whose first argument is an array literal starting with `"git"`.

The `env` carries the settings when it comes from `gitEnvironment(process.env)` or `stagedEnvironment(root, env)` in `scripts/git-environment.ts`, spreads `gitHardening`, writes both keys, or is returned by a function in the same file whose every return carries them. The bound is `timeout` for `Bun.spawn` and `Bun.spawnSync`, `limitMilliseconds` for `startChild` and `startChildSession`, and the fourth argument of `runProcess`; `spawnBounded` is bounded by its default. A bound written as `undefined` does not count.

The rule refuses options it cannot read: options held in a parameter, returned by a call, or built with a spread. Write the options as an object literal at the call, or in a `const` initialised to one.

`git-spawn-environment` proves the same spawns strip the repository location variables. This rule is not applied to `tests/`.

## Why

`GIT_OPTIONAL_LOCKS=0` stops a read such as `git status` from taking the index lock, so it cannot collide with a hook or editor running git at the same time. `GIT_NO_LAZY_FETCH=1` stops git in a partial clone from fetching a missing object over the network in the middle of a local read. A git with no bound hangs its caller when a lock, a hook or the network stalls.

## Bad

```ts
Bun.spawnSync(["git", "status"], { env: withoutRepositoryLocation(process.env), timeout: 5_000 });
```

```ts
Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });
```

```ts
function run(options: Bun.SpawnOptions.OptionsObject) {
  return Bun.spawnSync(["git", "status"], options);
}
```

## Good

```ts
import { gitEnvironment } from "./git-environment.ts";

Bun.spawnSync(["git", "status"], { cwd: root, env: gitEnvironment(process.env), timeout: 5_000 });
```

```ts
runProcess(["git", "status"], root, gitEnvironment(process.env), 5_000);
```
