# tests-no-sleep

Waiting on wall time: `Bun.sleep`, `sleepSync`, `node:timers/promises` or a promise that only resolves from `setTimeout`.

## Why

A fixed wait passes on a fast machine and fails on a loaded one, so the test becomes flaky. Waiting on the event the test is about is exact. To bound a wait, pass the event to `boundedWait` from `tests/support/bounded-wait.ts`, which clears its timer and names its limit.

## Bad

```ts
await new Promise((resolve) => setTimeout(resolve, 100));
```

## Good

```ts
await server.ready;
```
