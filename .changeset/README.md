# Changesets

A branch that changes any gated path needs a changeset in this folder. `bun src/cli.ts changesets gate` decides which paths are gated; its refusal names the first gated path and the Repair.

- Add a changeset: `bun run --bun changeset add --minor bun-typescript-template -m "<past-tense summary>"`, then run `git add .changeset`.
- Record a gated change with no consumer effect: `bun run --bun changeset add --empty`, then run `git add .changeset`.
- Include a later line starting with `Action:` in every `major` changeset to tell the reader what to do. On a branch that changes a gated path the gate refuses a `major` changeset without one, and the test job catches the rest.

Run `bun run check:changesets` before you push.
