# process-runner-only

`process.exit` and `process.reallyExit` are refused in every form, a direct call included, in `src/`, `scripts/` and `tests/`: set `process.exitCode` and return instead. In `tests/` the rule refuses only one kind of spawn, a `Bun.spawn` or `Bun.spawnSync` passed `detached: true`, because that process group outlives a test that fails or times out before stopping it; start it with `startChild` from `scripts/process-runner.ts`, which stops every group it started when the test file ends. `startChild` takes `input` (bytes or a stream), `outputLimitBytes` and an `onOutput` watcher; a short child a synchronous caller needs runs through `runChildAndWait`, which stops its group when it returns, under the same time limit and output limit.

Direct process spawns and `process.exit` calls outside `scripts/process-runner.ts` are gated by Fallow G4, and this rule refuses the JavaScript and TypeScript forms Fallow's call matcher does not see: destructuring or aliasing `Bun` or `process` members (`spawn`, `spawnSync`, `$`, `exit`), computed member access (`Bun["spawnSync"]`, `process["exit"]`), access through `globalThis.Bun` or `globalThis.process`, wrapped callees (`as`, `satisfies`, `!`, `<T>`, instantiation, sequence expressions), function references passed as values or invoked through `.call`/`.apply`/`Reflect.apply`, and Bun Shell (`` $`...` `` imported from `"bun"` or `` Bun.$`...` ``).

## Why

Fallow G4 stops new direct process spawns and hard exits from spreading across `src/` and `scripts/`, but its static call matcher only sees direct calls (`Bun.spawnSync(...)`, `Bun.spawn(...)`, `import { spawn } from "bun"`, `child_process.*`, `process.exit(...)`). Destructured, aliased, computed, wrapped, value-referenced, `globalThis`, or Bun Shell forms would bypass G4 without this rule.

## Bad

```ts
const { spawnSync } = Bun;
spawnSync(["git", "status"]);
```

```ts
Bun["spawnSync"](["git", "status"]);
```

```ts
globalThis.process.exit(1);
```

```ts
import { $ } from "bun";
await $`git status`;
```

```ts
Bun.spawn(["sleep", "30"], { detached: true });
```

## Good

```ts
import { startChild } from "../scripts/process-runner.ts";
```

```ts
process.exitCode = 1;
return;
```
