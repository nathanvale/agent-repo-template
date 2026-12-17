# Fallow gate refusals

`quality:fallow:gate` checks Fallow diff rules and recorded hit ratchets against the base branch.

When it exits with an uncaught Git or Fallow error, resolve the error named in the refusal and run `bun run quality:fallow:gate` again from the repository root.
