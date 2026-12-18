# Test-only exports refusals

`quality:fallow:test-only-exports` checks that source files do not export symbols used only by tests.

When it exits with an uncaught Fallow or file error, resolve the error named in the refusal and run `bun run quality:fallow:test-only-exports` again from the repository root.
