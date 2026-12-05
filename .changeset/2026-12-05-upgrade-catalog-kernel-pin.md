---
"bun-typescript-template": patch
---

`bun run upgrade plan` and `bun run upgrade apply` now resolve `agent-cli-kernel` dependencies pinned through a Bun workspaces catalog (`catalog:` in `workspaces.catalog` or top-level `catalog`, and `catalog:<name>` in `workspaces.catalogs.<name>` or top-level `catalogs.<name>`), while keeping full 40-character commit validation and direct-dependency refusal wording unchanged. No action is required for generated repositories.
