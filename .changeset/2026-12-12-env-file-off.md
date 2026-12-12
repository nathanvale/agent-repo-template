---
"bun-typescript-template": minor
---

Bun no longer reads an env file (`.env`, `.env.local`, `.env.<NODE_ENV>`) from the working folder on its own. The template's `bunfig.toml`, a generated repository's `bunfig.toml` and each Workspace package's `bunfig.toml` now start with `env = false`, so `bun run`, `bun test` and `bun install` there leave an env file alone, and the generated `start` script runs `bun --no-env-file run`, so it holds even outside the repository root. A command still reads an env file when its caller passes `--env-file` (`bun --env-file=.env run <script>`, `bun test --env-file=.env`).

Action: Generated repositories get `env = false` and the new `start` script on their next Template upgrade. A repository that relied on Bun reading `.env` on its own (for a script, a test, or a registry token that `bunfig.toml` names as `$NPM_TOKEN`) must now pass `--env-file=.env` to that command, or set the variable in its shell or hosted check. A Workspace repository that added its own package under `packages/` must add `env = false` as the first line of that package's `bunfig.toml`, because Bun reads `bunfig.toml` only from the folder it runs in and the upgrade reaches only the packages the template ships.
