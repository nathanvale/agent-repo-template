# Build bundles refusals

`bun run build:bundles` builds or checks the repository's distribution bundles.

When it exits with an uncaught error, resolve the file or kernel error the refusal names and run `bun run build:bundles` again from the repository root.

A bundle can be at most 64 MiB. When an entry builds to more, make it import less. When the existing bundle is larger, remove it and build again.
