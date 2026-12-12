# require-exit-code-message

`expect(<x>.exitCode)` or `expect(<x>.code)` with no message, or with a constant one. The same holds for a bare `exitCode` and for a name destructured from an `exitCode` or `code` key, as in `const { exitCode: status } = run; expect(status)`.

## Why

When the run fails, `expect(run.exitCode).toBe(0)` prints `expected 0, received 1` and never the stderr that says why. Bun's `expect(value, message)` prints the message on failure, so passing the run's own error text puts the cause in the failure. A refused `--json` run of a kernel command writes its error envelope to stdout and leaves stderr empty, so pass both streams. A constant message says nothing about this run.

`generated-repository/scripts/rewrites/expect-messages.ts` (in a generated repository, `scripts/rewrites/expect-messages.ts`) adds `` `${<x>.stderr}${<x>.stdout}` `` where the types show the run has both (each Buffer read with `.toString()`), `<x>.stderr` where it has only stderr, upgrades a message that reads only one of the run's two streams, and lists the rest as `file:line reason`.

## Bad

```ts
expect(run.exitCode).toBe(0);
expect(run.exitCode, "the command failed").toBe(0);
const { exitCode } = run;
expect(exitCode).toBe(0);
```

## Good

```ts
expect(run.exitCode, `${run.stderr}${run.stdout}`).toBe(0);
```
