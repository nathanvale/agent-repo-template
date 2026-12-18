# Repository settings refusals

`bun run repo-settings` inspects or applies the repository's GitHub Repository settings and Rulesets.

When it exits with an uncaught error, run `bun run repo-settings` again from the repository root; if the GitHub CLI failed, run `gh auth status` and repair what it names first.
