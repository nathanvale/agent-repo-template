const fallowConfigFile = ".fallowrc.json";
const unchangedRename = "R100";

export type EntryKind =
  | "ignorePatterns"
  | "entry"
  | "boundaries.coverage.allowUnmatched";
const entryKinds: readonly EntryKind[] = [
  "ignorePatterns",
  "entry",
  "boundaries.coverage.allowUnmatched",
];

export type RevisionTree = {
  readonly config: unknown;
  readonly files: readonly string[];
};
export type GitRead = (args: readonly string[]) => {
  readonly stdout: string;
  readonly code: number;
};

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.entries(value).find(([key]) => key === name)?.[1]
    : undefined;
}

function patternsOf(config: unknown, kind: EntryKind): readonly string[] {
  const value = kind.split(".").reduce(field, config);
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function entryKey(kind: EntryKind, pattern: string): string {
  return kind === "ignorePatterns" ? pattern : `${kind}: ${pattern}`;
}

function matching(pattern: string, files: readonly string[]): string[] {
  const glob = new Bun.Glob(pattern);
  return files.filter((file) => glob.match(file));
}

function isMove(
  from: string,
  to: string,
  before: RevisionTree,
  after: RevisionTree,
  renames: ReadonlyMap<string, string>,
): boolean {
  const destinations = new Set(
    matching(from, before.files).map((file) => renames.get(file)),
  );
  const matched = matching(to, after.files);
  return (
    destinations.size > 0 &&
    matched.length === destinations.size &&
    matched.every((file) => destinations.has(file))
  );
}

/**
 * Returns the keys, in the Fallow gate's allowance form, of every entry whose
 * pattern moved with its files: each file the old pattern matched was renamed
 * with unchanged content, and the new pattern matches exactly those files.
 */
export function movedEntryKeys(
  before: RevisionTree,
  after: RevisionTree,
  renames: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const kind of entryKinds) {
    const was = patternsOf(before.config, kind);
    const now = patternsOf(after.config, kind);
    const removed = was.filter((pattern) => !now.includes(pattern));
    for (const pattern of now.filter((item) => !was.includes(item))) {
      const from = removed.findIndex((old) =>
        isMove(old, pattern, before, after, renames),
      );
      if (from < 0) continue;
      removed.splice(from, 1);
      keys.add(entryKey(kind, pattern));
    }
  }
  return keys;
}

function parseConfig(text: string): unknown {
  try {
    return Bun.JSONC.parse(text);
  } catch {
    return undefined;
  }
}

function revisionTree(git: GitRead, rev: string): RevisionTree | undefined {
  const files = git(["ls-tree", "-r", "-z", "--name-only", rev]);
  const config = git(["show", `${rev}:${fallowConfigFile}`]);
  if (files.code !== 0 || config.code !== 0) return undefined;
  return {
    config: parseConfig(config.stdout),
    files: files.stdout.split("\0").filter(Boolean),
  };
}

function unchangedRenames(
  git: GitRead,
  base: string,
  head: string,
): ReadonlyMap<string, string> {
  const diff = git([
    "diff",
    "-M",
    "--diff-filter=R",
    "--name-status",
    "-z",
    base,
    head,
  ]);
  const renames = new Map<string, string>();
  if (diff.code !== 0) return renames;
  const fields = diff.stdout.split("\0");
  for (let at = 0; at + 2 < fields.length; at += 3) {
    const [status, from, to] = fields.slice(at, at + 3);
    if (status === unchangedRename && from && to) renames.set(from, to);
  }
  return renames;
}

/**
 * Reads two revisions through Git and returns the moved entry keys between
 * them; an unreadable side yields none, so the gate keeps refusing.
 */
export function readMovedEntryKeys(
  git: GitRead,
  base: string,
  head: string,
): ReadonlySet<string> {
  const before = revisionTree(git, base);
  const after = revisionTree(git, head);
  if (!before || !after) return new Set();
  return movedEntryKeys(before, after, unchangedRenames(git, base, head));
}
