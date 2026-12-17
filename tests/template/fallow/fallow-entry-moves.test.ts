import { describe, expect, test } from "bun:test";
import { readMovedEntries } from "../../../generated-repository/scripts/fallow-entry-moves.ts";

type EntryKind =
  | "ignorePatterns"
  | "entry"
  | "boundaries.coverage.allowUnmatched";
type RevisionTree = {
  readonly config: unknown;
  readonly files: readonly string[];
};
type GitRead = Parameters<typeof readMovedEntries>[0];

function fakeGit(
  before: RevisionTree,
  after: RevisionTree,
  renames: ReadonlyMap<string, string>,
  edited: ReadonlySet<string>,
): GitRead {
  const trees = new Map([
    ["base", before],
    ["head", after],
  ]);
  return (args) => {
    const [command, ...rest] = args;
    const rev = rest.at(-1) ?? "";
    if (command === "ls-tree") {
      const tree = trees.get(rev);
      return tree
        ? { code: 0, stdout: tree.files.map((file) => `${file}\0`).join("") }
        : { code: 128, stdout: "" };
    }
    if (command === "show") {
      const tree = trees.get(rev.replace(/:.*$/u, ""));
      return tree
        ? { code: 0, stdout: JSON.stringify(tree.config) }
        : { code: 128, stdout: "" };
    }
    if (command === "diff" && rest.at(-2) === "base" && rev === "head")
      return {
        code: 0,
        stdout: [...renames]
          .map(
            ([from, to]) =>
              `${edited.has(from) ? "R087" : "R100"}\0${from}\0${to}\0`,
          )
          .join(""),
      };
    return { code: 1, stdout: "" };
  };
}

function movedEntryPairs(
  before: RevisionTree,
  after: RevisionTree,
  renames: ReadonlyMap<string, string>,
  edited: ReadonlySet<string> = new Set(),
): (readonly [string, string])[] {
  const moved = readMovedEntries(
    fakeGit(before, after, renames, edited),
    "base",
    "head",
  );
  return [...moved].flatMap(([kind, patterns]) =>
    [...patterns].map((pattern) => [kind, pattern] as const),
  );
}

const cases = 200;
const words = ["support", "probe", "fixtures", "loopback", "helpers", "data"];

function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("pick needs a non-empty list");
  return item;
}

function folderOf(random: () => number, depth: number): string {
  return Array.from({ length: depth }, () => pick(random, words)).join("/");
}

function configWith(kind: EntryKind, patterns: readonly string[]): unknown {
  if (kind === "ignorePatterns") return { ignorePatterns: patterns };
  if (kind === "entry") return { entry: patterns };
  return { boundaries: { coverage: { allowUnmatched: patterns } } };
}

type Move = {
  readonly kind: EntryKind;
  readonly before: RevisionTree;
  readonly after: RevisionTree;
  readonly renames: ReadonlyMap<string, string>;
  readonly from: string;
  readonly to: string;
  readonly literal: boolean;
  readonly packageFolder: string;
  readonly movedName: string;
};

function generatedMove(seed: number): Move {
  const random = generator(seed);
  const kind = pick(random, [
    "ignorePatterns",
    "entry",
    "boundaries.coverage.allowUnmatched",
  ] as const);
  const oldFolder = `tests/${folderOf(random, 1 + Math.floor(random() * 3))}`;
  const packageFolder = `packages/${pick(random, words)}-${seed}`;
  const newFolder =
    random() < 0.5
      ? `${packageFolder}/${oldFolder}`
      : `${packageFolder}/${oldFolder.slice("tests/".length)}`;
  const names = Array.from(
    { length: 1 + Math.floor(random() * 3) },
    (_, at) => `${pick(random, words)}-${at}.ts`,
  );
  const byGlob = names.length > 1 || random() < 0.5;
  const from = byGlob ? `${oldFolder}/*.ts` : `${oldFolder}/${names[0]}`;
  const to = byGlob ? `${newFolder}/*.ts` : `${newFolder}/${names[0]}`;
  const moved = byGlob ? names : names.slice(0, 1);
  const others = ["src/index.ts", "README.md"];
  const left = names.filter((name) => !moved.includes(name));
  return {
    kind,
    from,
    to,
    literal: !byGlob,
    packageFolder,
    movedName: names[0] ?? "",
    before: {
      config: configWith(kind, [from]),
      files: [...others, ...names.map((name) => `${oldFolder}/${name}`)],
    },
    after: {
      config: configWith(kind, [to]),
      files: [
        ...others,
        ...left.map((name) => `${oldFolder}/${name}`),
        ...moved.map((name) => `${newFolder}/${name}`),
      ],
    },
    renames: new Map(
      moved.map((name) => [`${oldFolder}/${name}`, `${newFolder}/${name}`]),
    ),
  };
}

const seeds = Array.from({ length: cases }, (_, at) => at + 1);

describe("readMovedEntries over generated moves", () => {
  test("a pure move of every matched file with its pattern is allowed", () => {
    for (const seed of seeds) {
      const move = generatedMove(seed);
      expect(
        movedEntryPairs(move.before, move.after, move.renames),
        `seed ${seed}`,
      ).toEqual([[move.kind, move.to]]);
    }
  });

  test("a matched file renamed with edits (below R100) is refused", () => {
    for (const seed of seeds) {
      const move = generatedMove(seed);
      const edited = new Set([...move.renames.keys()].slice(0, 1));
      expect(
        movedEntryPairs(move.before, move.after, move.renames, edited).length,
        `seed ${seed}`,
      ).toBe(0);
    }
  });

  test("a moved pattern that also matches a file it did not match before is refused", () => {
    for (const seed of seeds) {
      const move = generatedMove(seed);
      const folder = move.to.slice(0, move.to.lastIndexOf("/"));
      const widened = `${folder}/**`;
      const after: RevisionTree = {
        config: configWith(move.kind, [widened]),
        files: [...move.after.files, `${folder}/extra-file.ts`],
      };
      expect(
        movedEntryPairs(move.before, after, move.renames).length,
        `seed ${seed}`,
      ).toBe(0);
    }
  });

  test("a new pattern with no removed pattern to move from is refused", () => {
    for (const seed of seeds) {
      const move = generatedMove(seed);
      const after: RevisionTree = {
        config: configWith(move.kind, [move.from, "src/index.ts"]),
        files: move.before.files,
      };
      expect(
        movedEntryPairs(move.before, after, new Map()).length,
        `seed ${seed}`,
      ).toBe(0);
    }
  });

  test("a moved pattern that keeps its shape but matches fewer files than moved is refused", () => {
    const kinds: readonly EntryKind[] = [
      "ignorePatterns",
      "entry",
      "boundaries.coverage.allowUnmatched",
    ];
    const renames = new Map([
      ["tests/support/a.ts", "packages/x/tests/support/a.ts"],
      ["tests/support/b.ts", "packages/y/tests/support/b.ts"],
    ]);
    for (const kind of kinds) {
      const before: RevisionTree = {
        config: configWith(kind, ["tests/support/*.ts"]),
        files: [...renames.keys()],
      };
      const after: RevisionTree = {
        config: configWith(kind, ["packages/x/tests/support/*.ts"]),
        files: [...renames.values()],
      };
      expect(movedEntryPairs(before, after, renames).length, kind).toBe(0);
    }
  });

  test("a glob rewritten with a folder that is not its own prefix is refused", () => {
    const renames = new Map([["tests/a.ts", "packages/x/tests/a.ts"]]);
    const before: RevisionTree = {
      config: configWith("ignorePatterns", ["te*ts/a.ts"]),
      files: [...renames.keys()],
    };
    const after: RevisionTree = {
      config: configWith("ignorePatterns", ["packages/x/tests/a.ts"]),
      files: [...renames.values()],
    };
    expect(movedEntryPairs(before, after, renames)).toEqual([]);
  });

  test("a rename that changes the file name is not a folder move, so its glob is refused", () => {
    const renames = new Map([["tests/a.ts", "packages/x/b.ts"]]);
    const before: RevisionTree = {
      config: configWith("ignorePatterns", ["tests/*.ts"]),
      files: [...renames.keys()],
    };
    const after: RevisionTree = {
      config: configWith("ignorePatterns", ["packages/x/*.ts"]),
      files: [...renames.values()],
    };
    expect(movedEntryPairs(before, after, renames)).toEqual([]);
  });

  test("a moved pattern that matches other files of the same count is refused", () => {
    for (const seed of seeds) {
      const move = generatedMove(seed);
      const after: RevisionTree = {
        config: configWith(move.kind, ["src/index.ts"]),
        files: move.after.files,
      };
      const one = new Map([...move.renames].slice(0, 1));
      const before: RevisionTree = {
        config: configWith(move.kind, [[...one.keys()][0] ?? ""]),
        files: move.before.files,
      };
      expect(movedEntryPairs(before, after, one).length, `seed ${seed}`).toBe(
        0,
      );
    }
  });

  test("a pattern that matched no file before is refused even when it matches none after", () => {
    for (const seed of seeds) {
      const move = generatedMove(seed);
      const before: RevisionTree = { config: move.before.config, files: [] };
      const after: RevisionTree = { config: move.after.config, files: [] };
      expect(
        movedEntryPairs(before, after, new Map()).length,
        `seed ${seed}`,
      ).toBe(0);
    }
  });

  test("a pattern widened to a folder glob that matches only the moved files is refused, in every kind", () => {
    const kinds = new Set<EntryKind>();
    for (const seed of seeds) {
      const move = generatedMove(seed);
      kinds.add(move.kind);
      const after: RevisionTree = {
        config: configWith(move.kind, [`${move.packageFolder}/**`]),
        files: move.after.files,
      };
      expect(
        movedEntryPairs(move.before, after, move.renames).length,
        `seed ${seed}`,
      ).toBe(0);
    }
    expect(kinds.size).toBe(3);
  });

  test("a literal pattern rewritten to a file-name glob that matches only the moved file is refused, in every kind", () => {
    const kinds = new Set<EntryKind>();
    for (const move of seeds
      .map(generatedMove)
      .filter((each) => each.literal)) {
      kinds.add(move.kind);
      const after: RevisionTree = {
        config: configWith(move.kind, [`**/${move.movedName}`]),
        files: move.after.files,
      };
      expect(movedEntryPairs(move.before, after, move.renames).length).toBe(0);
    }
    expect(kinds.size).toBe(3);
  });

  test("a pattern moved under a different entry kind is refused", () => {
    const move = generatedMove(1);
    const other: EntryKind = move.kind === "entry" ? "ignorePatterns" : "entry";
    const after: RevisionTree = {
      config: configWith(other, [move.to]),
      files: move.after.files,
    };
    expect(movedEntryPairs(move.before, after, move.renames).length).toBe(0);
  });

  test("leaving a negation (!old/a.ts) behind when moving old/*.ts to new/*.ts is refused", () => {
    const renames = new Map([
      ["old/a.ts", "new/a.ts"],
      ["old/b.ts", "new/b.ts"],
    ]);
    const before: RevisionTree = {
      config: configWith("ignorePatterns", ["old/*.ts", "!old/a.ts"]),
      files: ["old/a.ts", "old/b.ts"],
    };
    const after: RevisionTree = {
      config: configWith("ignorePatterns", ["new/*.ts", "!old/a.ts"]),
      files: ["new/a.ts", "new/b.ts"],
    };
    expect(movedEntryPairs(before, after, renames)).toEqual([]);
  });

  test("moving old/*.ts and its negation !old/a.ts together to new/*.ts and !new/a.ts is allowed", () => {
    const renames = new Map([
      ["old/a.ts", "new/a.ts"],
      ["old/b.ts", "new/b.ts"],
    ]);
    const before: RevisionTree = {
      config: configWith("ignorePatterns", ["old/*.ts", "!old/a.ts"]),
      files: ["old/a.ts", "old/b.ts"],
    };
    const after: RevisionTree = {
      config: configWith("ignorePatterns", ["new/*.ts", "!new/a.ts"]),
      files: ["new/a.ts", "new/b.ts"],
    };
    expect(movedEntryPairs(before, after, renames)).toEqual([
      ["ignorePatterns", "new/*.ts"],
    ]);
  });

  test("negated exceptions take precedence over positive patterns regardless of array order", () => {
    const renames = new Map([
      ["old/a.ts", "new/a.ts"],
      ["old/b.ts", "new/b.ts"],
    ]);
    const before: RevisionTree = {
      config: configWith("ignorePatterns", ["!old/a.ts", "old/*.ts"]),
      files: ["old/a.ts", "old/b.ts"],
    };
    const staleNegation: RevisionTree = {
      config: configWith("ignorePatterns", ["!old/a.ts", "new/*.ts"]),
      files: ["new/a.ts", "new/b.ts"],
    };
    const movedNegation: RevisionTree = {
      config: configWith("ignorePatterns", ["!new/a.ts", "new/*.ts"]),
      files: ["new/a.ts", "new/b.ts"],
    };
    expect(movedEntryPairs(before, staleNegation, renames)).toEqual([]);
    expect(movedEntryPairs(before, movedNegation, renames)).toEqual([
      ["ignorePatterns", "new/*.ts"],
    ]);
  });
});
