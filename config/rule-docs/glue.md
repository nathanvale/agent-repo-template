# scripts-are-glue

Anything in `scripts/` that is more than glue: `process.exit(...)` or `process.exitCode`, `throw`, logic (`if`, `?:`, `switch`, `try`, loops, functions, classes), or a file longer than 20 lines.

## Why

Anything a person or agent runs by name is a command of the template's front door, `src/cli.ts`. The command gives JSON output, help, and refusals that end with a `Repair:` line. An exit code or a throw set outside the kernel carries no repair, so a file in `scripts/` may only call such a command. Proof: `tests/template/lint/glue.test.ts` lints a planted `process.exit(1)` and expects this rule.

The scripts listed in `glue-recorded.json` are the rule's recorded exception, each with its reason. Bootstrap copies the check scripts into generated repositories, so they stay as written until the toolkit spec turns them into commands. The list only shrinks.

## Bad

```ts
if (process.argv.length < 3) process.exit(1);
```

## Good

```ts
import "../src/cli.ts";
```

Move the logic into a command under `src/<subject>/`, register it in `src/front-door-commands.ts`, declare each refusal as a station with its repair, and call the command from `package.json`, a hook, or a one-line wrapper like the one above.
