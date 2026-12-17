# Agent repo template glossary

This file owns the template's words: Bootstrap's recipe table, the Toolkit, the
kernel split, and the gates that keep its code honest. `GLOSSARY-MAP.md` names
the glossaries for every other word, including the kernel's. Shared tool words
belong here, and the kernel holds a copy.

## Language

An `_Avoid_` line lists words not to use for its term. A note in parentheses
says when: it covers the words before it, back to the previous note or
semicolon. The writer and the reviewer hold those words, because the names
check cannot tell what a name means. The names check refuses a word with no note
after it in every file and folder name and public declaration name under the
folder of the glossary that lists it, and in tracked Markdown prose through the
prose gate (where noted words warn without failing). A word sits bare on an
`_Avoid_` line only when every sense it has in repository prose has a glossary
term; otherwise it carries a note. It refuses a word noted
`(unqualified)` as a whole name only when
[Words that need a qualifier](#words-that-need-a-qualifier) also lists it.
For new file names, folder names and exported symbols against the base, look in
the glossary first; if it has a word for this, use it. Every word must come
from a term heading here or in `glossary-ownership.json`, the design words, a
tracked path or public declaration name on the base branch (excluding Avoid and
Qualify words), or `names-plain-words.json`; otherwise propose it for the names
table in your pull request for the repository owner's decision.

### Creating a repository

**Template**:
The repository `nathanvale/agent-repo-template`: the canonical owner of
Bootstrap, the Toolkit and the Toolchain list. It does not own the kernel or
add-on source.
_Avoid_: bun template, bun-typescript-template (former name)

**Foundation**:
The template, kernel repository, composer, checker, exemplar and
agent-cli-design skill together. It is broader than the kernel.

**Bootstrap**:
The command that writes a new generated repository's thin files, root files,
starter files and Toolkit pin, once. After Bootstrap, the repository changes
only by its own commits and by Pin moves.
_Avoid_: scaffold, generator, init (for Bootstrap)

**Source packet**:
The planning material for the repository Bootstrap is asked to make, given as a
local path or a web address. Bootstrap records it in the generated repository
without the home folder.

**Recipe**:
One row of the recipe table. It says which folders Bootstrap copies into a
generated repository and which check command that repository runs.

**Recipe table**:
The module that holds the recipe Bootstrap follows. It holds one row.

**Recipe copy**:
One source and destination in a recipe, with an optional list of files to copy.

**Generated repository**:
A repository made by Bootstrap, or brought onto the Toolkit by Adoption.
_Avoid_: project, host (unqualified), app, consumer (for a generated repository)

**Pull request template**:
The pull request body template Bootstrap writes into every generated
repository, matching the `pr` skill's template.

**Issue template**:
The issue body template Bootstrap writes into every generated repository,
written for people, with a folded section for builders.

**CLI inventory**:
The check that a repository has exactly one application CLI, found across its
source, manifests, scripts and documented invocations.

**Front door**:
A repository's own command line, the one its runnable tools go through, built
on `agent-cli-kernel`, with JSON output, help and a Repair line on every
refusal. It is the `src/cli.ts` of its Front door package, or of the root in a
one-package repository. It excludes the Toolkit command line: a generated
repository has both. See also Toolkit command line.
_Avoid_: script (for a runnable tool outside the front door)

**Front door package**:
The Workspace package holding the Front door, at the `packages/<name>` folder
Bootstrap's `--front-door-package` option names.

**Layout**:
A repository's kind, one package or workspace, recorded in its stamp. A stamp
with no layout means one package.

**Overlay**:
The template folder holding what differs in a Workspace repository from the
one-package recipe: whole files, and key overlays merged into its JSON files.

**Path map**:
Bootstrap's one map from one-package paths to a Workspace repository's paths.
A Template upgrade maps no path.

**User folder suite**:
The per-user folder name under the machine's cache and state folders that
groups a suite's tools, such as the Kernel cache and the Front door's state
folder. See also Kernel cache.

**Pointer skill**:
A short skill Bootstrap writes into a generated repository for one skill that
its installed kernel ships. It carries that skill's trigger, sends readers to
the full skill inside the installed kernel, and names the pinned commit it was
written for. Tests fail when that commit differs from the pin or the installed
kernel lacks the full skill.
_Avoid_: stub, copy (for a pointer skill)

**Template version**:
One released state of the template, named by a git tag.
_Avoid_: version (unqualified); release, pin (for a template version)

**Template upgrade**:
Carrying the template's changes between the commit a generated repository's
stamp records and a newer template commit into that repository, keeping the
repository's own edits. `bun run upgrade plan` previews the per-file merge;
`bun run upgrade apply` writes the merged result onto a branch without touching
the repository's working tree. It does not move a pin on its own.

**Template upgrade check limit**:
The longest a Template upgrade waits for a generated repository's own check
command and follow-up check steps, set by `templateUpgrade.checkTimeoutSeconds`
in `HEAD:package.json` (default: 900 seconds). A Pin move's check command and
regenerate step wait the same limit.

### The Toolkit

**Toolkit**:
The Tool packages that the template holds and that generated repositories
install at their Toolkit pin. Each Tool package is part of the Toolkit.
_Avoid_: toolkit package, tools package, template tooling, add-on (for the toolkit; the kernel's glossary owns Add-on)

**Tool package**:
One package of the Toolkit, kept in the template and named under the
`@nathanvale` scope. A Tool package is part of the Toolkit and a kind of
Workspace package.
_Avoid_: add-on, plugin (for a tool package); toolkit (for one package)

**Toolkit command line**:
The command line the Toolkit installs into a generated repository, beside that
repository's Front door. It is part of the Toolkit. See also Front door.
_Avoid_: template bin

**Toolkit pin**:
The record, in a generated repository, of the template and one full commit in
it whose Tool packages that repository uses. It has the shape of the kernel's
Pin and names the template instead of the kernel; the same file also records
the kernel pin. See also Sibling repository.
_Avoid_: template pin, template commit, toolkit version (for a toolkit pin)

**Toolkit migration**:
One numbered, run-once step inside a Pin move that changes a generated
repository's thin files or root files and is recorded, so no move applies it
twice. It is part of a Pin move. A Kernel migration moves a whole repository
onto an installed kernel; a Toolkit migration is one step of a move. Each has a
Toolkit migration number, four digits, never reused. See also Kernel migration.
_Avoid_: migration (unqualified); codemod, upgrade step (for a toolkit migration)

**Adoption**:
The first Pin move that brings a generated repository onto the Toolkit,
replacing its copied tooling with Thin files and a Toolkit pin. It is a kind of
Pin move. See also Eject.
_Avoid_: onboarding, conversion, migration (for adoption)

**Eject**:
Copying a generated repository's Tool package files back into it and removing
its Toolkit pin, so it leaves the Toolkit and the Toolkit gate. See also
Adoption.
_Avoid_: vendor, fork, detach (for eject)

**Thin file**:
A file in a generated repository that extends or imports a Tool package and
holds only that repository's own settings.
_Avoid_: stub, shim, wrapper, generated config, hidden config (for a thin file)

**Toolchain list**:
The one list, in the template, of the Toolchain's accepted versions. A Pin move
applies it to a generated repository, and a gate refuses a repository whose
versions differ (for Bun, one below the Support floor). The Toolchain pin is part
of it.
_Avoid_: versions list, toolchain versions list, version matrix, toolchain pin (for the whole list)

**Workspace package**:
A package that a repository's workspace lists. A repository with no workspace
has one, its root package.
_Avoid_: workspace member, member (unqualified), sub-package (for a workspace package)

**Workspace repository**:
A repository whose root manifest lists Workspace packages.

**Package lister**:
The one function that lists a repository's Workspace packages from its root
manifest and tracked paths, or returns `["."]` when the manifest lists no
workspaces.

**Toolkit gate**:
A gate that runs a candidate template commit against every generated repository
with a Toolkit pin, and refuses it when any of them gains a failing stage. It is
a kind of Gate.
_Avoid_: release gate (while tool packages are linked), ecosystem run, canary (for a toolkit gate)

**Support floor**:
The oldest Bun a repository accepts.

**Latest Bun check**:
A nightly run of the template on the newest Bun. It blocks nothing.

**Turborepo**:
The task runner every repository uses to run its build and test tasks and to
replay unchanged ones from a cache shared across worktrees. Also called `turbo`
(its command) and `turbo.json` (its settings). Turborepo's own command words,
such as prune, affected and task, keep Turborepo's meaning in names that wrap
them.
_Avoid_: Turbopack (a bundler), monorepo tool (for Turborepo)

### Marked blocks

**Marked block**:
The lines between a matching pair of Block markers in a file people also edit,
which only the tool named in the markers rewrites. See also Sealed block (Agent
Wiki Core's glossary).
_Avoid_: agent block (people read them too), code block, fenced block, generated block, tool block, region, section, managed block (for a marked block; managed block is Turborepo's and Ansible's word)

**Block marker**:
One of the two whole comment lines that open and close a Marked block and name
the tool that owns it.
_Avoid_: anchor (a planted fault's Anchor); fence, sentinel, delimiter, tag (for a block marker)

**Check routes**:
The Marked block in `AGENTS.md` naming the command for each check question. Each
repository lists only commands it has. See also Naming routes, Upgrade routes.
_Avoid_: command list, cheat sheet (for check routes)

**Naming routes**:
The Marked block in `AGENTS.md` pointing to the skill or check for finding
terms, structuring the glossary, and naming files and symbols. See also Check
routes, Upgrade routes.
_Avoid_: naming guide (for naming routes)

**Upgrade routes**:
The Marked block in `AGENTS.md` holding the Template upgrade and Pin move
commands. See also Check routes, Naming routes.
_Avoid_: upgrade guide (for upgrade routes)

**ADR**:
An architecture decision record under `docs/adr/` capturing a hard-to-reverse
design decision and its trade-offs.

### Agent features

**Agent environment**:
The settings that mark a session as an agent's, so tools print agent output without
colour. The Doctor warns when an agent session lacks them.
_Avoid_: agent mode (Bun's name for its own behaviour change), agent flags (for an agent environment)

**Agent evaluation**:
A fixed suite of real tasks given to an agent, each scored by checks, run before
and after a change to compare pass, turns, tokens, cost and time. It reports and
never gates. Names may shorten it to `evals`, as the `agent-evals` package does.
_Avoid_: benchmark (for an agent evaluation)

**Stop hook**:
The template's Claude Code hook, run on Claude Code's Stop event, that runs when
an agent tries to stop: while the affected build and test tasks fail, it keeps
the agent working with the failure in front of it, and after three blocked stops
in a row it steps aside. It is a kind of hook, not a Gate: it never refuses a
change, and the commit hook and the Hosted check stay the gates.
_Avoid_: stop gate (for a stop hook)

**Flaky test**:
A test that passed and failed on the same code in one hunt. A flaky test is a
kind of Recorded hit: only the nightly hunt adds one, and a change may only
remove one.
_Avoid_: unstable test, intermittent test (for a flaky test)

**Dependency advisory**:
A Doctor finding for a high or critical advisory against an installed package,
naming each direct dependency that brings the package in, with its repair.
_Avoid_: vulnerability warning, audit failure (for a dependency advisory)

**Release-age wait**:
The time a new version of a package must have been published before a
repository installs it: three days, except for the repository's own packages.
_Avoid_: cooldown, quarantine (for a release-age wait)

**Turborepo telemetry**:
The anonymous usage data Turborepo sends unless switched off.

**Orphan report**:
A Doctor finding that lists processes still running from the repository's
worktrees whose parent has gone, with what started each. It reports and never
stops a process.
_Avoid_: zombie list, process cleanup (for an orphan report)

**Decision section**:
The section of a pull request body that lists the questions a change raises for
its reviewer to decide, taken from Fallow's decision surface.
_Avoid_: decisions list, open questions (for a decision section)

**Mutation run**:
A nightly run that makes small deliberate changes to recently changed code and
reports which ones no test catches. It reports and never gates; a real survivor
becomes a test or a Planted fault. See also Negative control.
_Avoid_: mutation gate, mutant test (for a mutation run)

**Quick loop**:
A test run that stops after its first few failures, for an agent's inner loop.
Full runs in the Check command and the Hosted check never stop early.
_Avoid_: fast test, smoke test (for a quick loop)

**Language server**:
The compiler's editor protocol mode, which answers pull diagnostics for an
unsaved buffer. The template proves and names the route; a harness starts it.

### Template gates

**File size gate**:
The gate that refuses a tracked text file over its token limit unless a recorded
hit admits it. It is a kind of Gate.
_Avoid_: token check (for the file size gate)

**Glossary contract**:
The rules keeping glossaries consistent. `GLOSSARY-MAP.md` links every glossary
with its folder; every link resolves; each heading has one owner (another
glossary may keep a linked pointer); and Avoid lines come from the nearest and
root glossaries. It is a kind of Gate, and part of the Names check.
_Avoid_: glossary rules (for the glossary contract)

**Content path**:
A pattern for non-code files, such as notes, whose names the Names check skips.
Adding one needs a Recorded-hit approval.

### Source layout

**Subject folder**:
A folder directly under `src/` that owns one subject, holding its Subject
interface, its Subject command when it registers one, and its internal files.

**Subject interface**:
The file `<subject>.ts` inside a Subject folder, the only file other modules may
import from that folder. It declares its own exports and never re-exports from
other files.

**Subject command**:
The file `command.ts` inside a Subject folder, the only file the command registry
may import from that folder.

### The kernel split

**Kernel split**:
The whole change that moves the kernel and add-on source and their tests out
of the template into the kernel repository, so each generated repository gets
the kernel through its pin. See also Kernel migration.
_Avoid_: extraction, migration (when the kernel split is meant)

**Sibling repository**:
A repository beside another on the same machine, reached by a local path or
package link. A generated repository's linked Tool packages come from a Sibling
repository at its Toolkit pin.
_Avoid_: sister repository, sister checkout (for a sibling repository); submodule, dependency (unless one is meant)

**Kernel migration**:
Moving a repository that Bootstrap made before the kernel split onto an
installed kernel at a pin. It is a kind of Pin move, because it creates the
repository's first kernel pin. It moves a whole repository; a Toolkit migration
is one step inside a move. See also Toolkit migration and Kernel split.
_Avoid_: upgrade, migration (unqualified)

### Pins

**Pin verification**:
Checking from git history alone that a pinned commit is reachable from where
the pin's kernel branch points on the pin's own remote, and that the carry-out
commit is that commit or an ancestor of it. The kernel's glossary defines
[Carry-out identity](https://github.com/nathanvale/agent-cli-kernel/blob/main/GLOSSARY.md).
A pin move and the template's Hosted check run it.
_Avoid_: pin check (say pin verification)

**Pin move**:
Creating or changing the Toolkit pin, kernel pin or both. Applies the Toolchain
list and unrecorded Toolkit migrations, then runs the check command; once the
Toolkit lands, the only way a generated repository takes template changes.
_Avoid_: bump, update, upgrade, template upgrade (for a pin move)

**Pin move report**:
What changed in the kernel between a pin move's old and new pinned commits,
written for the move's reviewer.
_Avoid_: diff, changelog (for a pin move report)

**Index flag**:
A Git index setting on a tracked file that can hide a local edit from status. A
Pin move refuses either flag on paths it writes and names the repair.
_Avoid_: hidden file, locked file (for an index flag)

**Regenerate step**:
Optional script that rewrites tracked files built from installed packages. A
Pin move runs it after install and before check, committing its changes;
rerunning changes nothing.
_Avoid_: build step, codegen (for the regenerate step)

**Bundle**:
Committed, minified single-file build stamped with the kernel commit. Checked
against a fresh build, plus owner execute (shebang, mode 755) when executable.

**Kernel trial**:
Making one repository from a candidate kernel commit, with every add-on
selected, and running its check command.
_Avoid_: canary, dry run (for a kernel trial)

### Reading and installing a kernel

**Kernel lockfile**:
The lockfiles the template keeps for generated repositories, one per Layout,
once a pin move has written them. Every add-on selection shares them.
_Avoid_: lockfile (unqualified); package set lockfile (for the kernel lockfile)

**Kernel reader**:
The Module that reads the kernel's files at one commit of a kernel repository.
_Avoid_: reader (unqualified; Reader is the Contract 3 word for a program that parses an envelope)

**Git file**:
The git identities module's record of a plain file's path, mode and blob identity.
Its type is `GitFile`.

**Kernel root**:
The kernel reader's record of one declared folder at a commit, with its path,
tree identity and files. Its type is `KernelRoot`, used for the kernel's own
roots and each add-on's root.

**Kernel seam**:
The Seam at the kernel reader's Interface, where a kernel repository at one
commit is supplied. A test can supply a stand-in.

**Kernel cache**:
The one bare clone of the kernel repository kept under the machine's cache
folder, for when neither the environment nor a Sibling repository supplies the
kernel. Bootstrap and, until it retires, the Template upgrade use it. See also
User folder suite.
_Avoid_: cache (unqualified)

### Coding standards

**Rule table**:
The table of coding standards this repository has learned from review, with
what enforces each one today. Each line is a Rule row.

**Review only**:
The level of a rule row that has no gate, so the reviewer applies its guide.

**Partial**:
The level of a rule row whose gates cover only part of it, so the reviewer
applies the guide to the rest.

**Parked gate**:
A gate agreed for a rule row that does not exist yet and has no slot to be
built in. The rule table lists it under Planned (parked).

**Single witness**:
A lesson seen once, held until a second distinct Witness lets it become a Rule
row.

**Unproved**:
A case with no passing evidence from the run or host it needs, reported as
unproved and never as a pass.

**Expect message**:
The second argument of `expect(value, message)`: the run's own error text, which
the test runner prints when the assertion fails.

### Test runs

**Test run**:
The launcher every test script starts. It runs the tests in their own process
group with the temp folder pointed at a Test run folder, stops that group when
the run ends, removes the folder, and names any entry the tests left in the
system temp folder.

**Test run folder**:
The one temporary folder that a Test run's tests and all their child processes
see as the system temp folder. The Test run makes and removes it, and a preload
cleans up if the run itself is killed.

**Bounded wait**:
A test's wait that gives up at a stated limit; `boundedWait` owns it.

**Needs-loopback gate**:
A test gate that skips a test needing a loopback connection inside a sandbox
that refuses one. It refuses only on the Hosted check; elsewhere it skips.

**Pull request check**:
The local run, against the pull request base, of the gates the Hosted check runs
on a pull request, including the changeset and recorded-hit growth gates. It is
separate from the Check command, which judges the checkout alone. See also Check
command.
_Avoid_: PR check, pre-push check, hosted-only gate (for a pull request check)

### Shared tool words

**Toolchain pin**:
The Bun version a repository runs on. It is part of the Toolchain list. Its
Doctor warns above it and fails below the Support floor.

**Check command**:
The one command a repository runs to show that it is sound. The template, the
kernel repository and every generated repository each have their own. In a Bun
repository it runs as `bun run check`; `bun check --no-script` is Bun's
built-in type check, not the check command. See also Pull request check.
_Avoid_: check (unqualified)

**Hosted check**:
A repository's check command and gates as its forge runs them on pull requests
and pushes.
The template's pull-request workflow is named `Hosted check`.
_Avoid_: CI (unqualified)

**Gate**:
A required validation that can refuse a change before it lands in a repository.
Every tool that can refuse a change is a kind of Gate: its glossary heading
keeps its own name (Names check, File size gate, Toolkit gate, Pull request
check), and its command keeps the plain word `check`.
_Avoid_: proof, admission, guard (for a gate), check (unqualified)

**Test surface**:
An Interface that tests drive the way a caller does.
_Avoid_: test seam (a Seam is where behaviour can vary; nothing varies at a test surface)

**Test area**:
A named set of tests that runs on its own. It is not a Turborepo task.

**Process runner**:
The one module that starts every child process, each in its own process group,
under the time and output limits and with only the input it is given,
stopping the whole group on a timeout, a failure or the command line's own
exit. It lives in the kernel's command line.
_Avoid_: spawn helper, exec wrapper (for the process runner)

**Negative control**:
A break made on purpose to show that a test or gate can fail. It can be made
once by hand, or kept as a Planted fault.
_Avoid_: mutation, canary (for a negative control)

**Planted fault**:
A Negative control kept as a patch, which the test named in its Fault record must
keep catching in a Fault replay. Each changed region is placed by an Anchor.
_Avoid_: mutant, mutation, canary (for a planted fault)

**Fault record**:
The entry that names a Planted fault, the test that must catch it, and the
commit it undoes. See also Fault replay.

**Anchor**:
The text that places one changed region of a Planted fault's patch: the lines the
region removes or, when it only adds lines, the unchanged lines next to it. See
also Block marker, which is not an anchor.

**Recorded hit**:
A violation that already existed when its gate landed. The record gives its
reason and lets the gate pass until a change fixes it. Every recorded hit lives
in the repository's one recorded-hits folder. Each list of recorded hits is a
ratchet: a change may only remove entries, and only the gate or hunt that finds
a violation adds one, unless a reviewed change records a Recorded-hit approval
naming its ticket and reason. A Flaky test is a kind of recorded hit.
_Avoid_: known hit, allowlist, baseline (for a recorded hit)

**Recorded-hit approval**:
The part of a Recorded hit that admits it after its gate landed, naming its
ticket, reason and owner. It is removed with its hit. Approvals are re-keyed
with their file when it moves.
_Avoid_: allowlist, waiver; exception (for a recorded-hit approval)

**Refusal**:
A tool declining to act before it changes anything. Its message names the
cause and the repair.
_Avoid_: rejection (for a refusal)

**Repair**:
The next step a failure message tells the reader to take.
_Avoid_: fix (for the step; a fix is a commit)

**Doctor**:
The command that checks, before work starts, that a checkout can run the
repository's check command and gates, and names a repair for each failure.

**Toolchain**:
The tools a repository's check command and gates use, at the versions the
Toolchain list accepts: Bun, Turborepo, the compiler, the formatter, the linter
(ESLint), the Markdown linter (rumdl) and the dead-code tool (Fallow).

**Lint rule**:
One rule the linter enforces on code, with a message that names its repair. A
lint rule can be the gate of a rule row.
_Avoid_: rule (unqualified)

**Names check**:
The check that holds every tracked file and folder name to the words of the
glossaries `GLOSSARY-MAP.md` links, applies the same rules to public
declarations through the symbol gate, and holds tracked Markdown prose to Avoid
lines through the prose gate. It is a kind of Gate, and the Glossary contract is
part of it.

**Symbol gate**:
The part of the names check that applies the glossary's Avoid and Qualify rules
to public declaration names. Its refusal gives the file, line, name, rule and repair.

**Prose gate**:
The part of the names check that applies the glossary's Avoid rules to tracked
Markdown prose. It is a kind of Gate: it refuses clear collisions and warns on
soft ones, naming the file, line, word and preferred terms.

**Public surface**:
The file selection the symbol gate reads, per repository or per Workspace
package. The template and the kernel each select their own.

**Public declaration**:
An exported name on the public surface, including immediate public members,
parameters and return properties. Private members, locals and nested members
are outside it. A recorded hit names its file and declaration independently of
line numbers, for example `CommandResult.proof` in its `declaration` field.

**Repo gardener**:
The role that keeps the rule table and the names true. Its four jobs are Sow,
Gate, Weed and Stake.
_Avoid_: steward, janitor

**Sow**:
The repo gardener's job of recording the lesson of a correction or review
finding beside its witness.

**Weed**:
The repo gardener's job of removing a rule row, guide bullet, link definition
or reference that nothing uses any more.
_Avoid_: clean up, prune (for a weed)

**Stake**:
The repo gardener's job of holding a file or folder name to the glossary's
words.

**Rule row**:
One coding standard in the rule table, with what enforces it today.

**Witness**:
A commit or review thread that shows a mistake: the commit that fixed it, the
review thread that caught it, or a commit that carries it. See also Single
witness.

**Gate note**:
The note, kept in a repository's standards, that says what a rule row's gates
refuse and where, what stays with the reviewer, and which witnesses taught it.

**Citable origins**:
The repositories, other than a repository itself, whose commits and review
threads a citation in that repository's standards may name.
_Avoid_: recorded origin (that is one repository and one commit), allowed hosts

**Claim tag**:
The mark on a claim in a plan that says how sure it is: passed on Linux,
passed on macOS only, designed and not run, decided by Nathan, or open.
_Avoid_: confidence, status (for a claim tag), proven (for a prototype run)

**Changeset**:
One Markdown file recording a change on a gated path, its version level for each
package it changes, its summary, and for a major change the line telling the
reader what to do.
_Avoid_: change note, release note, changelog (for a changeset)

**Changelog**:
A `CHANGELOG.md` file that `changeset version` updates, with a section per
version: one at the template's root and one in each Tool package.

**Gated path**:
A path whose changes require a changeset on a pull request, set per repository
or per Workspace package.
_Avoid_: shipped path (for a gated path)

**Plain word**:
A word a new name may use that no glossary term holds, recorded with its reason.
_Avoid_: allowlist (for a plain word)

**Layout rule**:
One rule for the names a folder may hold, and the repair that names the right
place for anything else.
_Avoid_: allowlist, folder policy (for a layout rule)

## Words that need a qualifier

Each of these words names different things in different projects. In the name
of a file, a folder, a test, a commit or a public declaration, pair it with a word that says which
one you mean, as `test-proof` does.

_Qualify_: host, project, starter, profile, proof, manifest, probe, copy, dependency, reader, checker, migration, parent, floor, owner, guard
