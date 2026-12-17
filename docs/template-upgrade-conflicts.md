# Resolving Template upgrade conflicts

When `bun run upgrade apply` stops as `conflicts` or `resolution-in-progress`, the [Template upgrade](template-upgrade.md) worktree `.worktrees/template-upgrade-<target7>` holds the merge.

## Resolving conflicts and rerunning

1. Open `.worktrees/template-upgrade-<target7>` and resolve each listed conflict (removing all `<<<<<<< ours`, `=======`, and `>>>>>>> new` markers):
   - When the template deleted a file you edited, the file holds your content wrapped with an empty `>>>>>>> new (deleted by template)` side. Remove the markers to keep your file, or delete the file to accept the template's deletion.
   - When you deleted a file the template changed, the file is written with an empty `<<<<<<< ours (deleted by owner)` side and the template's content on the `new` side. Remove the markers to take the template's file, or delete the file to keep it deleted.
2. Run the exact same `bun run upgrade apply --repository PATH [--to REF]` command again.
3. Because the worktree differs from a fresh merge (including when a resolution deletes a conflicted file) and has no remaining markers, `apply` uses your resolved tree (without re-merging or nesting markers), runs `bun install`, then `bun run check` (unless `--no-check`), stages only the changed paths by name (including `bun.lock` if `bun install` updated it), commits, creates `template-upgrade/<base7>-<target7>`, and removes the worktree.
4. Rerunning `apply` after completion reports `already-done` and exits `0`.
5. If a run is interrupted at any step before completion, rerunning the same `apply` command converges to the same branch and tree. If `.worktrees/template-upgrade-<target7>` is left over from an older `HEAD`, `apply` refuses and leaves it untouched so your edits are never lost.

## Committing a resolution by hand

When `apply` stops as `conflicts` or `resolution-in-progress`, it writes the full upgrade commit message (subject, changesets and the `Fallow skip list changes:` section) to `template-upgrade-commit-message` in the upgrade worktree's Git folder (`git rev-parse --git-path template-upgrade-commit-message`), so the file is never staged. The text report names the commands, and `--json` adds `commitMessageFile`, `commitCommand` and, when needed, `recordedHitsCommand`:

1. In the upgrade worktree, run `bun install`. When the upgrade changes Fallow or TypeScript settings, or `package.json` is in conflict so `apply` cannot read its scripts, the report names `bun install && bun run quality:fallow:record-hits` instead. That command records every Fallow hit again, not only the `analysis_identity` that `apply`'s own step (see [Refreshing Fallow recorded-hits identities](template-upgrade.md#refreshing-fallow-recorded-hits-identities)) refreshes. Check `git diff recorded-hits/` and revert every entry it adds or widens, keeping the `analysis_identity` change: the hosted check refuses a pull request whose recorded hits grow.
2. Stage by path every changed file until `git status` is clean: the resolved files, `bun.lock`, the rewritten `recorded-hits/*` files, and the upgrade changeset when `plan` printed a `Changeset:` line (a hand commit does not write it; add `.changeset/template-upgrade-<target7>.md` yourself). Then run `commitCommand`: `git -C <worktree> commit -F <message file>`. When the upgrade adds Fallow skip-list entries, the command sets `TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS` for the commit hook, as `apply`'s own commit does.
3. Rerun the same `apply` command to create `template-upgrade/<base7>-<target7>` from that commit. A file left unstaged keeps the worktree dirty, and the rerun refuses with `worktree_exists_other_head`.

`quality:fallow:gate` reads the `Fallow skip list changes:` section from the commit that changes `.template.json`. A hand commit without it fails the gate with one `weakened-tests` finding for each entry the template added.

## Marked blocks

`CODING_STANDARDS.md`, `AGENTS.md` and the `docs/agents/` docs hold Marked blocks that `.template.json` records. The upgrade rewrites only the text inside each block and keeps the repository's lines outside it. It adds a missing block after the repository's lines, including into a doc the repository wrote itself, with a notice asking you to delete repository text the block repeats. When that repeated text is a heading, `bun run check` refuses the duplicate and `apply` stops as `check-failed`: delete the repository's copy in `.worktrees/template-upgrade-<target7>`, then rerun the same `apply` command.
