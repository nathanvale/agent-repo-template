# Bootstrap

Bootstrap creates a generated repository with the kernel at the template's
Pin, records where it came from, and leaves a repository whose own check
command passes out of the box. It refuses a request it cannot honour safely
and leaves every existing byte in place.

## Sub-features

- `bootstrap-help` prints the command discovery for
  `bun-typescript-template.bootstrap`: its summary, route, options and
  possible results.
- `bootstrap-green` creates a repository whose `package.json` names the
  kernel at the template's Pin.
- `bootstrap-provenance` writes `.template.json` and `AGENTS.md`
  naming the template commit and the source packet.
- `bootstrap-ready` lets the generated repository install, pass its check
  command and run its CLI.
- `bootstrap-refuse-destination` refuses a non-empty destination or one inside
  the template.
- `bootstrap-refuse-request` refuses a missing flag, a relative source packet,
  or an option it does not know, such as the retired `--profile`.
- `bootstrap-refuse-archive` refuses to run from a copy with no git history.

## How to get to it (user POV)

- Run `bun run bootstrap <flags>` from a git clone of the template, as the
  template README shows.
- Add `--json` for one kernel JSON envelope on stdout (both success and
  refusal; stderr is empty).

## Driving it with session.sh

Preconditions:

- A launched run; `doctor` passes.
- `$run/work/generated/` holds no folder named in these recipes.
- `KERNEL_REPOSITORY` names a clone of the kernel repository that holds the
  template's pinned commit, exported before recording. The run's clone has no
  kernel repository beside it.

- **Help.** Record `bootstrap-help` in `template`:
  `bun run bootstrap --help`. Exit 0; stdout starts with
  `bun-typescript-template.bootstrap (repository-local)` and
  `Create a Bun TypeScript repository with the kernel at the template's Pin, its kernel lockfile and pointer skills.`,
  then lists `Route: bootstrap`, `Options:` (`--destination`,
  `--source-packet`, `--name`) and `Possible results:`.
- **Green.** Record `bootstrap-green` in `template`:
  `bun run bootstrap --destination $run/work/generated/repository --source-packet $packet --json`.
  Exit 0; stdout is one kernel JSON envelope (`"contractVersion":"3.0.0"`,
  `result.commandIdentity` `"bun-typescript-template.bootstrap"`,
  `result.causeCode` `"SUCCESS_COMPLETED"`, `result.outcome` `"success"`)
  whose `result.data` holds `"status":"created"`, the destination,
  `sourcePacket` and a `generatedFiles` count, and no `profile`, `starter`
  or `variant`; stderr is empty. Then record `bootstrap-pin` in
  `generated/repository`: `grep agent-cli-kernel package.json`. It names
  `github:nathanvale/agent-cli-kernel#` and the commit in the template's
  `kernel-pin.json`.
- **Green, human line.** Record `bootstrap-human` in `template`:
  `bun run bootstrap --destination $run/work/generated/human --source-packet $packet`.
  Exit 0; stdout starts with
  `Created a repository at <path>, with the kernel at the template's Pin.`
  followed by the indented JSON data block (`"status": "created"`,
  `destination`, `generatedFiles`, `sourcePacket`).
- **Provenance.** Record `bootstrap-provenance` in `generated/repository`:
  `cat .template.json AGENTS.md`. `.template.json` has `templateRevision`
  equal to the launched commit, `templateDirty` is `false`, `sourcePacket`
  equals `$packet`, and names no `profile` or `starter`; `AGENTS.md` carries
  no `Template source:` line.
- **Green, ready.** In `generated/repository`, record `bootstrap-base`:
  `git init -q -b main && git commit -q --allow-empty -m "chore: establish comparison base"`,
  then `bootstrap-install`: `bun install --frozen-lockfile`, then
  `bootstrap-check`: `bun run check`, then `bootstrap-smoke`:
  `bun run start --help`. Each exits 0; the check transcript shows `0 fail`
  and Fallow's JSON with `"total_issues":0`; the smoke prints
  `Usage: repository <command> [options]`.
- **Red, destination.** Record `bootstrap-refuse-not-empty`: rerun the green
  command unchanged. Exit 3; stdout holds one kernel JSON envelope with
  `"message":"destination already contains files. Repair: choose a new or empty directory; existing bytes were preserved"`,
  `result.commandIdentity` `"bun-typescript-template.bootstrap"`,
  `result.causeCode` `"DOMAIN_BOOTSTRAP_REFUSED"`, `result.outcome`
  `"refused"`, `result.transactionState` `"unchanged"`, `result.exitCode` `3`
  and `result.repairAction` naming the repair; stderr is empty.
  Record `bootstrap-refuse-inside` with `--destination ./inside`. Exit 3;
  stderr reads
  `bun-typescript-template: destination must be outside the template repository. Repair: choose a fresh destination outside this checkout [DOMAIN_BOOTSTRAP_REFUSED]`
  and stdout is empty. Then record `git status --porcelain` in `template`:
  empty.
- **Red, request.** Record each, in `template`:
  - `bootstrap-refuse-missing`: `bun run bootstrap --destination $run/work/generated/missing`.
    Exit 2; stderr reads
    `bun-typescript-template: The required option --source-packet is missing. [USAGE_INVALID_INVOCATION]`
    and stdout is empty.
  - `bootstrap-refuse-packet`: `--source-packet relative/packet`. Exit 3;
    stderr reads
    `bun-typescript-template: source packet must be an absolute path, a ~/ path, or an HTTP(S) URL. Repair: pass --source-packet an absolute path, a ~/ path, or an HTTP(S) URL [DOMAIN_BOOTSTRAP_REFUSED]`
    and stdout is empty.
  - `bootstrap-refuse-retired`: `--profile durable` with the other flags and
    `--json`. Exit 2; stdout holds one kernel JSON envelope with
    `"message":"The invocation uses --profile, an option this command does not declare."`,
    `result.causeCode` `"USAGE_INVALID_INVOCATION"`, `result.outcome`
    `"refused"`, `result.exitCode` `2` and `result.repairAction`
    `"Correct the invocation using this command's discovery."`; stderr is empty.
  - After all three, `ls -A $run/work/generated` lists only the green folders.
- **Red, archive.** Record `bootstrap-archive-copy` in `template`:
  `mkdir ../archive && git archive HEAD | tar -x -C ../archive && ln -s "$PWD/node_modules" ../archive/node_modules`,
  then `bootstrap-refuse-archive` in `archive`:
  `bun run bootstrap --destination $run/work/generated/from-archive --source-packet $packet --json`.
  Exit 3; stdout holds one kernel JSON envelope with
  `"message":"cannot read the template's commit with git. Repair: rerun from a git clone of the template"`,
  `result.causeCode` `"DOMAIN_BOOTSTRAP_REFUSED"`, `result.outcome`
  `"refused"` and `result.exitCode` `3`; stderr is empty; no `from-archive`
  folder. (Without `node_modules`, `src/cli.ts` exits 1 before the kernel
  loads with
  `bun-typescript-template: node_modules/agent-cli-kernel is missing. Repair: bun install --frozen-lockfile.`.)
- **Planted fault.** Record `bootstrap-fault` in `template`:
  `bun run --silent fault-replay 76c8d28-recipe-pin`. Exit 0 and
  `KILLED 76c8d28-recipe-pin`: the type check refuses a recipe row without
  the Pin.

## Gotchas

- `bun run bootstrap` with no flags is a usage refusal (exit 2,
  `USAGE_INVALID_INVOCATION`, missing `--destination`). Pass `--help` for
  help.
- Without `--silent`, Bun prints `error: script "bootstrap" exited with code N`
  on stderr after a non-zero exit. Read the exit code, or pass `--silent`
  when checking for empty stderr.
- Bootstrap reads the template commit with git, so a GitHub zip download or a
  `git archive` copy is refused. Always launch from a clone.
- Without `KERNEL_REPOSITORY`, Bootstrap looks for the kernel repository
  beside the template, then in the kernel cache, which it clones from the
  pin's remote when empty. From an archive copy (with `node_modules` present)
  it refuses with `DOMAIN_BOOTSTRAP_REFUSED` and
  `cannot read the template's commit with git`, because git cannot say where
  the copy keeps its objects.
- `bun install --frozen-lockfile` in a generated repository fetches the kernel
  from GitHub at the pinned commit, so it needs the network.
- When `node` resolves to Bun's fallback (as in the `oven/bun` image),
  `quality:fallow` prints
  `fallow-type-aware: Cannot find package 'typescript' imported from .../node_modules/fallow-type-aware/src/backend.mjs`
  and the check exits 2 after the tests pass.
- The generated CLI names itself after `--name`, or the destination folder
  when `--name` is not given.
