# Fallow check refusals

`quality:fallow` runs Fallow against the repository and its recorded hits.

When it exits with an uncaught error, run `bun run quality:fallow` again from the repository root and check what holds or closes Fallow's standard output pipe.
