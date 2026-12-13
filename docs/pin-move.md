# Moving a generated repository's Pin

A Template upgrade never moves a generated repository's kernel Pin. A Pin move does, run from a template checkout:

```bash
bun run pin:plan <full kernel commit> --repository PATH
bun run pin:move <full kernel commit> --repository PATH
```

`pin:plan` prints the Pin move report and the changeset it would write, and changes nothing. `bun src/cli.ts pin move --help` lists each cause code with its meaning; `bun src/cli.ts pin move --help --json` adds each cause's repair (`repairAction`).

## What a Pin move needs

Both `pin:plan` and `pin:move` need:

- The root folder of a git working tree whose `HEAD` has a commit.
- The kernel repository cloned beside the template's main checkout, or `--kernel PATH`. Neither uses the kernel cache.
- A full 40-character kernel commit.

`pin:move` also needs, and `pin:plan` does not check:

- A branch checked out, not a detached `HEAD`.
- A clean `git status`, and no index flag on a path it writes.
- A kernel commit the repository does not already pin.
- No branch named `pin-move/<kernel7>` in the repository.

## What it runs and leaves behind

From the current `HEAD`, it creates branch `pin-move/<kernel7>`, writes the Pin into `package.json`, updates the pointer skills, runs `bun install`, then `bun install --frozen-lockfile`, then the repository's Regenerate step when `package.json` declares a `regenerate` script. It writes `.changeset/kernel-pin-<kernel7>.md`, runs `bun run check`, and commits the move on that branch.

When a step fails, it commits the attempt on that branch, renames it to `pin-move/<kernel7>-failed-<short commit of the attempt>`, checks out the branch you started from and reinstalls its Pin. Commit your fix on the branch you started from, not on the failed branch, then run `bun run pin:move` again.

## Order with a Template upgrade

Run the Template upgrade first: it regenerates both trees at your current Pin, and its notice names the template's Pin when the two differ. Then move the Pin to that commit. When the upgrade refuses because regenerating at your Pin fails (`regeneration_failed`), make sure `KERNEL_REPOSITORY` holds your Pin; if the target template commit needs a newer kernel commit, move the Pin first. Then run the upgrade again.
