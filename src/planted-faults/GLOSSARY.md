# Planted faults glossary

This glossary owns the words of the Fault result store under
`src/planted-faults`. Planted fault, Fault record, Fault replay, Verdict and
Anchor are defined in the root [GLOSSARY.md](../../GLOSSARY.md).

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
