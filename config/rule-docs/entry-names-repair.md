# entry-names-repair

Every `if (import.meta.main)` block in `src/` and `scripts/` is one call to a refusal entry: `runEntry` imported from a `refusal-entry.ts`, the kernel's `runProcess` imported from `agent-cli-kernel`, or, in the template's `src/cli.ts` only, the `runFrontDoor` that file declares. The rule matches the import, not the name, so a local function called `runEntry` does not pass. The block has no `else`. `runEntry` runs the entry's main, sets the exit code it returns, and turns any thrown error into one line on standard error that names the check, the cause and the entry's `Repair:`. Its text type holds `Repair: `, so the compiler refuses refusal text built with no `Repair: ` in it. The compiler does not check the repair an entry passes: `repair: ""` compiles.

A `runEntry` imported from a file listed under `refusalFiles` in `package.json` counts as well (see `repair-through-refusal-line`).

`signalEntries` in `config/entry-rules.mjs` lists the one entry the rule does not judge, with its reason: `scripts/skip-branch-gates.ts`, whose exit 1 is a signal to `bun run check` and not a refusal.

In the template, `bootstrap` and `upgrade` write a refusal through `writeCliError` in `src/shared/cli-error.ts` inside their own main, an allowed sink: it carries the kernel's `--json` envelope, which a one-line refusal cannot, and names a Repair for every error it writes. `runEntry` stays around their main for anything thrown outside it.

## Why

The repository's rule is that every refusal names its cause and a `Repair:`. The gaps are at entry points, not at throw sites: a block with no catch-all lets Bun print a raw stack, and a catch-all that prints only the message drops the Repair. Pull request 463 (`check-fallow`) was one such case.

The rule checks that a Repair is present, not that it is right. Write each entry's Repair by hand so it names a real next step for that command.

## Bad

```ts
if (import.meta.main) {
  const run = await runFallow(process.cwd(), process.env);
  process.exitCode = run.code;
}
```

```ts
if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stderr.write(`${String(error)}\n`);
  }
}
```

## Good

```ts
import { runEntry } from "./refusal-entry.ts";

if (import.meta.main)
  await runEntry(
    {
      check: "quality:fallow",
      repair: "run bun run quality:fallow again from the repository root.",
    },
    async () => (await runFallow(process.cwd(), process.env)).code,
  );
```
