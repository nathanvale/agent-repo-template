# tests-use-bounded-wait

`Promise.race` in a test file, read as a member, a computed member, through an alias, by destructuring or bound (`Promise.race.bind(Promise)`). `tests/support/bounded-wait.ts`, the one bounded-wait owner, is the only test file that may call it. In a Workspace repository the owner is `packages/test-support/tests/support/bounded-wait.ts`, imported as `boundedWait` from `@repo/test-support`.

## Why

A hand-written race against a timer often leaves the timer running after the event wins, which holds the test process open, and it can lose the slower promise's rejection. `boundedWait` takes the events and the limit, clears its timer when the wait ends either way, and names the limit in its timeout error.

## Bad

```ts
const ready = await Promise.race([
  server.ready,
  new Promise((_, reject) => setTimeout(() => reject(new Error("late")), 5_000)),
]);
```

## Good

```ts
import { boundedWait } from "../support/bounded-wait.ts";

const ready = await boundedWait([server.ready], {
  limitMilliseconds: 5_000,
  what: "The server's ready line",
});
```
