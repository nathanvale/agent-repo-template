---
"bun-typescript-template": patch
---

`packages/repository-checks/turbo.json` in generated Workspace repositories now lists `$TURBO_EXTENDS$`, `$TURBO_ROOT$/scripts/**`, `$TURBO_ROOT$/package.json`, `$TURBO_ROOT$/.agents/skills/**`, and `$TURBO_ROOT$/.changeset/**` as `tasks.test.inputs`. Pull requests that change only a root script, root `package.json`, a pointer skill, or a changeset now select `@repo/repository-checks#test` under `turbo run build test --affected` instead of skipping it or serving a stale cached pass.

Action: None.
