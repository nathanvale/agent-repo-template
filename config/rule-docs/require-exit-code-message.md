# require-exit-code-message

`expect(<x>.exitCode)` or `expect(<x>.code)` with no message, or with a constant one. The same holds for a bare `exitCode` and for a name destructured from an `exitCode` or `code` key, as in `const { exitCode: status } = run; expect(status)`. It also holds for a call whose name contains `exitCode` in any case, as in `expect(exitCodeOf(run))`, and for an object literal with an `exitCode` or `code` key, as in `expect({ caller, exitCode })`. An object literal that also has a `stderr`, `stdout`, `output`, `text` or `message` key is admitted with no message, since `toEqual`'s diff then prints that run text.

## Why

When the run fails, `expect(run.exitCode).toBe(0)` prints `expected 0, received 1` and never the stderr that says why. Bun's `expect(value, message)` prints the message on failure, so passing the run's own error text puts the cause in the failure. A refused `--json` run of a kernel command writes its error envelope to stdout and leaves stderr empty, so pass both streams. A constant message says nothing about this run.

`generated-repository/scripts/rewrites/expect-messages.ts` (in a generated repository, `scripts/rewrites/expect-messages.ts`, run as `bun run lint:expect-messages <folders>`) adds `` `${<x>.stderr}${<x>.stdout}` `` where the types show the run has both (each Buffer read with `.toString()`), `<x>.stderr` where it has only stderr, upgrades a message that reads only one of the run's two streams, and lists the rest as `file:line reason`.

## Bad

```ts
expect(run.exitCode).toBe(0);
expect(run.exitCode, "the command failed").toBe(0);
const { exitCode } = run;
expect(exitCode).toBe(0);
expect(exitCodeOf(run, "label")).toBe(1);
expect({ caller, exitCode }).toEqual({ caller, exitCode: 3 });
```

## Good

```ts
expect(run.exitCode, `${run.stderr}${run.stdout}`).toBe(0);
expect({ exitCode: run.exitCode, stdout: run.stdout }).toEqual({
  exitCode: 0,
  stdout: "",
});
```
