# Repository settings refusals

`bun run repo-settings` inspects or applies the repository's GitHub Repository settings and Rulesets.

When it exits with an uncaught error, run `bun run repo-settings` again from the repository root; if the GitHub CLI failed, run `gh auth status` and repair what it names first.

## Labels

Each managed label is declared in the `labels` list of `repository-settings.json`. A definition refusal names the entry and field to repair: a missing or longer than 50 character name, a colour that is not six hexadecimal digits without `#`, a description longer than 100 characters, or two names that differ only in case. A live label is never removed unless `--allow-remove-unmanaged-labels` is passed; without it, plan names the labels it keeps.
