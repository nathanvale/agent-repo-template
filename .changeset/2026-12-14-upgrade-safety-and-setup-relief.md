---
"bun-typescript-template": minor
---

Generated repositories now wrap `## Template upgrades` in `AGENTS.md` inside the `agent-repo-template-upgrade-routes` Marked block (recorded as `upgradeRoutesBlockSha256` in `.template.json` and verified by `check:standards-block`), keeping `## First commit` Bootstrap-only. Template upgrade now merges `[test] preload` arrays in `bunfig.toml` (preserving consumer entries, `env = false`, comments, and other sections), weeds stale shipped temporary `recorded-hits/file-size.json` entries when the upgraded file drops to 5,000 tokens or fewer, refuses linked-worktree targets on `upgrade apply`, reports older failed-attempt branches with real unique commit counts and safe manual commands without deleting them, and puts failing test names first in bounded `check-failed` summaries. The template also adds `bun run setup --no-tasks` for fresh worktrees and teaches `doctor` to recognise `url.<ssh>.pushInsteadOf` rewrites.

Action: Nothing to do by hand. Run a Template upgrade to adopt the `agent-repo-template-upgrade-routes` Marked block and updated `scripts/check-standards-block.ts`.
