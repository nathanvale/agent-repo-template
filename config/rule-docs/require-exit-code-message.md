# require-exit-code-message

`expect(<x>.exitCode)` or `expect(<x>.code)` with no message, or with a constant one.

## Why

When the run fails, `expect(run.exitCode).toBe(0)` prints `expected 0, received 1` and never the stderr that says why. Bun's `expect(value, message)` prints the message on failure, so passing the run's own error text puts the cause in the failure. A constant message says nothing about this run.

`generated-repository/scripts/rewrites/expect-messages.ts` (in a generated repository, `scripts/rewrites/expect-messages.ts`) adds `<x>.stderr` where the types show the run has one, and lists the rest as `file:line reason`.

## Bad

```ts
expect(run.exitCode).toBe(0);
expect(run.exitCode, "the command failed").toBe(0);
```

## Good

```ts
expect(run.exitCode, run.stderr).toBe(0);
```
