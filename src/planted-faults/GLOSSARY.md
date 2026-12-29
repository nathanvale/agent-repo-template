# Planted faults glossary

This glossary owns the words of Fault replay and the Fault result store under
`src/planted-faults`. Planted fault, Fault record and Anchor are defined in the
root [GLOSSARY.md](../../GLOSSARY.md).

**Fault replay**:
A run that applies each selected Planted fault's patch in a temporary worktree,
where the test its Fault record names must pass without the patch and fail with
it. Each patch yields a Verdict, except a remembered fault (see Fault result
store), which reports the earlier KILLED Verdict of its Fault key and is not
replayed. `--fresh` replays every selected fault; the nightly runs that way.

**Replay shard**:
One part of every Planted fault, named `<index>/<count>` with `--shard`. The
faults are dealt out in turn, so the parts 1/N to N/N hold each fault exactly
once. The nightly replays each part in its own job and passes only when every
part passed in the same attempt.
_Avoid_: batch, chunk (for a replay shard)

**Touched fault**:
A Planted fault whose Fault record, patch or test file changed since the
branch left its base (`origin/main` unless named), or whose patch names or is
placed into a file that changed. The pre-push hook, `bun run check:branch` and
the pull request `fault-replay` job replay exactly the touched faults.
_Avoid_: changed fault, affected fault (for a touched fault)

**Verdict**:
The result of judging one thing once: one planted fault in a fault replay, or
one commit at the commit message check. A remembered fault reports an earlier
Verdict, from a real replay of the same Fault key, not a new one.

**Fault key**:
The hash that names everything one Planted fault's Fault replay reads to reach
its Verdict: the git blob ids, in the commit the replay builds from the working
tree, of its Fault record, its patch, its test file, every file its patch names
or is placed into, and `bun.lock`, `mise.toml`, `bunfig.toml`, `mise.lock` and
both tsconfig files, with the store version and the running Bun version. A path
absent from that commit counts as absent, never as an empty file. Changing any
part gives a new key.
_Avoid_: cache key, hash (for the fault key)

**Fault result store**:
The folder of entries, one per Fault key, that a Fault replay writes only after
the Verdict KILLED and removes after any other Verdict. A selected Planted fault
whose key has a trusted entry is remembered: reported KILLED from that earlier
replay and not replayed again. An entry is trusted only if it parses, names the
same Fault key and Planted fault, and says KILLED; any other entry is reported
and its fault replayed. With no usable store (`FAULT_RESULT_STORE` relative or
empty, no cache folder, or a folder it cannot read or write), the replay
replays every selected fault and prints why; `off` turns it off silently. `--fresh` replays every selected fault and
rewrites its entries. On a laptop it sits in the template's folder under the
machine's cache folder (see User folder suite), shared by every worktree.
Losing or corrupting it costs only time. Tests and nested replays run with it
off.
_Avoid_: cache, fault cache (for the fault result store)
