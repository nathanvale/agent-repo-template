# Toolchain check refusals

`check:toolchain` verifies that installed tools match `mise.toml`, `package.json`, and the repository's pinned tool versions.

When it exits with an uncaught error, run `mise install` and `bun install` from the repository root, then run `bun run check:toolchain` again.
