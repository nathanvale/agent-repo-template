# Recorded health sizes refusals

`check:recorded-health-sizes` checks that files listed in `recorded-hits/fallow-health.json` do not grow past their recorded size.

When it exits with an uncaught Git or file error, resolve the error named in the refusal and run `bun run check:recorded-health-sizes -- --base <revision>` again from the repository root.
