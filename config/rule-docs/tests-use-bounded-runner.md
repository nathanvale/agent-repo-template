# tests-use-bounded-runner

## Why

Calling `Bun.spawn`, `Bun.spawnSync`, or `node:child_process` directly in tests can leave hung child processes running or outliving test teardown. Routing child processes through a repository-owned bounded runner enforces timeouts and cleans up child process groups.

## Bad

```ts
const child = Bun.spawn(["git", "status"]);
```

## Good

```ts
const result = spawnBounded(["git", "status"], { cwd: folder });
```
