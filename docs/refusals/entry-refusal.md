# Entry refusal

Entry scripts run through `runEntry` in `scripts/refusal-entry.ts` so every uncaught error prints its cause, a `Repair:` instruction, and a docs link before setting a non-zero exit code.

## Uncaught entry error

An entry script threw an error that its own check did not handle. Read the cause at the start of the line, apply the `Repair:` step, and run the command again from the repository root.
