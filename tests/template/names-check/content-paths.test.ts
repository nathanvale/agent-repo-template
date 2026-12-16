import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { NamesCheckResult } from "../../../scripts/check-names.ts";
import {
  publicSurfaceFile,
  readPublicSurface,
} from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  check,
  namesCheckFixture,
  put,
  thrownBy,
  unknownPathLine,
} from "./names-check-fixture.ts";

const { plainWordsRepository } = namesCheckFixture();

const note = "wiki/products/fender-player-ii-jazz-bass.md";
const noteWords = ["fender", "player", "ii", "jazz", "bass"];
const noteLines = [
  unknownPathLine("wiki", "wiki"),
  unknownPathLine("wiki/products", "products"),
  ...noteWords.map((word) => unknownPathLine(note, word)),
];
const passed: NamesCheckResult = { code: 0, stderr: "" };

function refused(lines: readonly string[]): NamesCheckResult {
  return { code: 1, stderr: lines.map((line) => `${line}\n`).join("") };
}

function surface(extra: object = {}): string {
  return JSON.stringify({
    exports: ["src/*.ts"],
    consumedExports: [],
    importers: [],
    ...extra,
  });
}

function repositoryWith(extra?: object): string {
  const root = plainWordsRepository();
  put(root, publicSurfaceFile, surface(extra));
  git(root, "add", "--", publicSurfaceFile);
  git(root, "commit", "--quiet", "--allow-empty", "-m", "content paths");
  return root;
}

function writeCall(file: string) {
  return () =>
    Promise.resolve(
      JSON.stringify({ tool_name: "Write", tool_input: { file_path: file } }),
    );
}

async function everyMode(
  root: string,
  paths: readonly string[],
): Promise<Map<string, NamesCheckResult>> {
  const results = new Map<string, NamesCheckResult>();
  const [first = ""] = paths;
  results.set(
    "--tool-call",
    await check(root, ["--tool-call"], writeCall(join(root, first))),
  );
  for (const path of paths) put(root, path, "# A note\n");
  results.set("<path>", await check(root, paths));
  git(root, "add", "--", ...paths);
  results.set("--staged", await check(root, ["--staged"]));
  results.set("--against", await check(root, ["--against", "HEAD"]));
  return results;
}

const modes = ["--tool-call", "<path>", "--staged", "--against"];

function inEveryMode(result: NamesCheckResult) {
  return new Map(modes.map((mode) => [mode, result]));
}

const everyModeBound = processWatchdog(modes.length);

test(
  "a note a content path matches passes in every mode",
  async () => {
    expect(
      await everyMode(repositoryWith({ contentPaths: ["wiki/**/*.md"] }), [
        note,
      ]),
    ).toEqual(inEveryMode(passed));
  },
  everyModeBound,
);

for (const [label, extra] of [
  ["no content paths", undefined],
  ["an empty content path list", { contentPaths: [] }],
] as const)
  test(
    `the same note with ${label} is refused in every mode`,
    async () => {
      expect(await everyMode(repositoryWith(extra), [note])).toEqual(
        inEveryMode(refused(noteLines)),
      );
    },
    everyModeBound,
  );

const avoided = "wiki/mutation-ideas.md";

test(
  "a content path skips Avoid words too",
  async () => {
    expect(
      await everyMode(repositoryWith({ contentPaths: ["wiki/*.md"] }), [
        avoided,
      ]),
    ).toEqual(inEveryMode(passed));
  },
  everyModeBound,
);

test(
  "the names check refuses an Avoid word outside a content path in every mode",
  async () => {
    const outside = await everyMode(repositoryWith(), [avoided]);
    for (const mode of modes) {
      expect(outside.get(mode)?.code, mode).toBe(1);
      expect(outside.get(mode)?.stderr, mode).toContain(
        `${avoided} uses "mutation"`,
      );
    }
  },
  everyModeBound,
);

test(
  "a path no content path matches is still refused in every mode",
  async () => {
    const unmatched = "notes/fender-bass.md";
    expect(
      await everyMode(repositoryWith({ contentPaths: ["wiki/**/*.md"] }), [
        unmatched,
      ]),
    ).toEqual(
      inEveryMode(
        refused([
          unknownPathLine("notes", "notes"),
          unknownPathLine(unmatched, "fender"),
          unknownPathLine(unmatched, "bass"),
        ]),
      ),
    );
  },
  everyModeBound,
);

test(
  "a new folder that also holds a file no content path matches keeps its name checked",
  async () => {
    const root = repositoryWith({ contentPaths: ["wiki/**/*.md"] });
    const paths = ["wiki/gizmo/notes.md", "wiki/gizmo/apply.json"];
    for (const path of paths) put(root, path, "{}\n");
    const expected = refused([
      unknownPathLine("wiki", "wiki"),
      unknownPathLine("wiki/gizmo", "gizmo"),
    ]);
    expect(await check(root, paths)).toEqual(expected);
    git(root, "add", "--", ...paths);
    expect(await check(root, ["--staged"])).toEqual(expected);
    expect(await check(root, ["--against", "HEAD"])).toEqual(expected);
  },
  processWatchdog(3),
);

const contentPathRefusals: readonly (readonly [
  string,
  unknown,
  object,
  string,
])[] = [
  [
    "not an array",
    "wiki/**/*.md",
    {},
    'public-surface.json: "contentPaths" is not an array of glob patterns. Repair: write it as an array such as ["wiki/**/*.md"], or remove it.',
  ],
  ...[1, "", "  ", null].map(
    (entry) =>
      [
        "not a non-empty string",
        ["wiki/**/*.md", entry],
        {},
        'public-surface.json: contentPaths[1] is not a non-empty string. Repair: write it as a glob pattern such as "wiki/**/*.md", or remove it.',
      ] as const,
  ),
  ...[
    "wiki/{a,b}.md",
    "wiki/[ab].md",
    "wiki/\\*.md",
    "!wiki/*.md",
    "wiki//a.md",
    "wiki/../src/a.md",
    "wiki/./a.md",
    "/wiki/a.md",
    "@(src|wiki)/**/*.md",
    "+(src)/*.md",
    "@(tests)/**/*.md",
    "@(.github)/*.md",
    "wiki/*.@(md|txt)",
    "wiki/a b.md",
    "wiki/caf\u00e9.md",
  ].map(
    (pattern) =>
      [
        "unprovable glob",
        [pattern],
        {},
        `public-surface.json: contentPaths[0] "${pattern}" uses glob syntax the names check cannot prove free of code. Repair: write it with only letters, digits, -, _ and . in names, the * and ? wildcards, and / between folders, with no empty, . or .. folder, such as "wiki/**/*.md".`,
      ] as const,
  ),
  ...[
    "**",
    "**/*",
    "**/*.md",
    "*/a.md",
    "w?ki/a.md",
    "notes.md",
    "src/**/*.md",
    "scripts/a.md",
    "tests/**/*.md",
    "config/*.md",
    "docs/**/*.md",
    "packages/a/README.md",
    "recorded-hits/a.md",
    "Src/a.md",
    ".github/a.md",
  ].map(
    (pattern) =>
      [
        "outside a content folder",
        [pattern],
        {},
        `public-surface.json: contentPaths[0] "${pattern}" does not start in a content folder, so it could match code, config or repository docs. Repair: start it with the literal name of the folder that holds the content, not src, scripts, tests, config, docs, packages, recorded-hits or a dot folder, such as "wiki/**/*.md".`,
      ] as const,
  ),
  ...[
    "wiki/**",
    "wiki/**/*",
    "wiki/**/*.ts",
    "wiki/*.tsx",
    "wiki/*.js",
    "wiki/*.mjs",
    "wiki/*.cjs",
    "wiki/*.d.ts",
    "wiki/*.TS",
    "wiki/*.m?",
    "wiki/README",
  ].map(
    (pattern) =>
      [
        "code extension",
        [pattern],
        {},
        `public-surface.json: contentPaths[0] "${pattern}" does not end in a literal non-code file extension, so it could match a .ts, .tsx, .js, .mjs or .cjs file. Repair: end it with the content's file extension, such as "wiki/**/*.md".`,
      ] as const,
  ),
  ...(
    [
      ["exports", "**/*.md"],
      ["exports", "wiki/**"],
      ["consumedExports", "wiki/*.{md,ts}"],
      ["consumedExports", "!src/**"],
      ["importers", "*/notes/*.md"],
      ["importers", "Wiki/a.md"],
      ["importers", "**"],
      ["exports", "@(wiki|x)/a.md"],
      ["exports", "wiki/*.@(md|ts)"],
      ["importers", "wiki/*.?(md)"],
    ] as const
  ).map(
    ([field, pattern]) =>
      [
        "shares a file with a surface pattern",
        ["wiki/**/*.md"],
        { [field]: [pattern] },
        `public-surface.json: contentPaths[0] "wiki/**/*.md" could match a file that the ${field} pattern "${pattern}" selects. Repair: narrow the content path or that pattern so no file can match both.`,
      ] as const,
  ),
];

for (const [kind, contentPaths, fields, message] of contentPathRefusals)
  test(`content path refusal, ${kind}: ${JSON.stringify(contentPaths)} with ${JSON.stringify(fields)}`, () => {
    expect(
      thrownBy(() => readPublicSurface(surface({ ...fields, contentPaths }))),
    ).toBe(message);
  });

test("readPublicSurface keeps content paths no code surface pattern can share a file with", () => {
  const contentPaths = ["wiki/**/*.md", "notes/2026/*-?.txt", "wiki/a.MD"];
  const kept: readonly string[] | undefined = readPublicSurface(
    surface({
      exports: ["src/**/*.ts", "**/*.ts", "wiki"],
      consumedExports: ["notes/*.json", "*/*.tsx"],
      importers: ["scripts/**", "**/*.mjs"],
      contentPaths,
    }),
  ).contentPaths;
  expect(kept).toEqual(contentPaths);
  expect(readPublicSurface(surface()).contentPaths).toBeUndefined();
});

test(
  "the names check stops with the refusal when a content path could match code",
  async () => {
    const root = plainWordsRepository();
    put(root, publicSurfaceFile, surface({ contentPaths: ["**/*"] }));
    expect(await check(root, [note])).toEqual({
      code: 2,
      stderr: `public-surface.json: contentPaths[0] "**/*" does not start in a content folder, so it could match code, config or repository docs. Repair: start it with the literal name of the folder that holds the content, not src, scripts, tests, config, docs, packages, recorded-hits or a dot folder, such as "wiki/**/*.md".\n`,
    });
  },
  processWatchdog(1),
);

test(
  "--against refuses a content path the base does not list until a reviewed change approves it",
  async () => {
    const root = repositoryWith();
    put(root, publicSurfaceFile, surface({ contentPaths: ["wiki/**/*.md"] }));
    put(root, note, "# A note\n");
    expect(await check(root, ["--against", "HEAD"])).toEqual(
      refused([
        'public-surface.json adds a content path "wiki/**/*.md", which HEAD does not record, so this change widens what the names check admits. Repair: remove it (name the content with glossary or plain words instead; a content path takes its approval in the top-level approved object, under contentPaths and keyed by the pattern); or, if it must stay, make a reviewed change that gives the entry an "approved" field naming the ticket or pull request that agreed it, with its reason.',
      ]),
    );
    put(
      root,
      publicSurfaceFile,
      surface({
        contentPaths: ["wiki/**/*.md"],
        approved: { contentPaths: { "wiki/**/*.md": "MAG-1" } },
      }),
    );
    expect(await check(root, ["--against", "HEAD"])).toEqual(passed);
  },
  processWatchdog(2),
);

const approvalRefusals: readonly (readonly [string, unknown, string])[] = [
  ...[
    [],
    null,
    { contentPaths: null },
    { contentPaths: ["MAG-1"] },
    { contentPaths: {}, wiki: "MAG-1" },
  ].map(
    (approved) =>
      [
        "approved shape",
        approved,
        'public-surface.json: "approved" is not { "contentPaths": { "<content path>": "<ticket or pull request>" } }. Repair: write each approval as a string under approved.contentPaths, keyed by its content path.',
      ] as const,
  ),
  [
    "approval for no content path",
    { contentPaths: { "wiki/**/*.md": "MAG-1", "notes/**/*.md": "MAG-2" } },
    'public-surface.json: approved.contentPaths "notes/**/*.md" approves no entry in contentPaths. Repair: remove the approval, or list its pattern in contentPaths in the same reviewed change.',
  ],
  [
    "approval text",
    { contentPaths: { "wiki/**/*.md": 1 } },
    'public-surface.json: approved.contentPaths "wiki/**/*.md" is not a string. Repair: write the approval as a string naming the ticket or pull request that agreed it.',
  ],
];

for (const [kind, approved, message] of approvalRefusals)
  test(
    `content path approval refusal, ${kind}: --against stops for ${JSON.stringify(approved)}`,
    async () => {
      const root = repositoryWith();
      put(
        root,
        publicSurfaceFile,
        surface({ contentPaths: ["wiki/**/*.md"], approved }),
      );
      expect(await check(root, ["--against", "HEAD"])).toEqual({
        code: 2,
        stderr: `${message}\n`,
      });
    },
    processWatchdog(1),
  );

test(
  "a file no content path matches under a content folder judges the existing folders above it",
  async () => {
    const root = repositoryWith({ contentPaths: ["wiki/**/*.md"] });
    const contentNote = "wiki/fender-bass-notes/jazz-player.md";
    put(root, contentNote, "# A note\n");
    git(root, "add", "--", contentNote);
    expect(await check(root, ["--staged"])).toEqual(passed);
    git(root, "commit", "--quiet", "-m", "note");
    const code = "wiki/fender-bass-notes/index.ts";
    const expected = [
      unknownPathLine("wiki", "wiki"),
      unknownPathLine("wiki/fender-bass-notes", "fender"),
      unknownPathLine("wiki/fender-bass-notes", "bass"),
      unknownPathLine("wiki/fender-bass-notes", "notes"),
      unknownPathLine(code, "index"),
    ].toSorted();
    const lines = (result: NamesCheckResult) => ({
      code: result.code,
      lines: result.stderr
        .split("\n")
        .filter((line) => line !== "")
        .toSorted(),
    });
    const refusedLines = { code: 1, lines: expected };
    expect(
      lines(await check(root, ["--tool-call"], writeCall(join(root, code)))),
    ).toEqual(refusedLines);
    put(root, code, "export {};\n");
    expect(lines(await check(root, [code]))).toEqual(refusedLines);
    git(root, "add", "--", code);
    expect(lines(await check(root, ["--staged"]))).toEqual(refusedLines);
    expect(lines(await check(root, ["--against", "HEAD"]))).toEqual(
      refusedLines,
    );
  },
  processWatchdog(5),
);

test(
  "--staged takes base-branch words with the staged content paths, not the working tree's",
  async () => {
    const root = repositoryWith({ contentPaths: ["wiki/**/*.md"] });
    put(root, "wiki/fender.md", "# A note\n");
    git(root, "add", "--", "wiki/fender.md");
    git(root, "commit", "--quiet", "-m", "note");
    put(root, publicSurfaceFile, surface());
    put(root, "src/fender.ts", "export {};\n");
    git(root, "add", "--", "src/fender.ts");
    expect(await check(root, ["--staged"])).toEqual(
      refused([unknownPathLine("src/fender.ts", "fender")]),
    );
  },
  processWatchdog(1),
);

const moveModes = ["<path>", "--staged", "--against"];

async function afterMove(
  root: string,
  from: string,
  to: string,
): Promise<Map<string, NamesCheckResult>> {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  git(root, "mv", "--", from, to);
  return new Map([
    ["<path>", await check(root, [to])],
    ["--staged", await check(root, ["--staged"])],
    ["--against", await check(root, ["--against", "HEAD"])],
  ]);
}

function committedWith(files: readonly string[]): string {
  const root = repositoryWith({ contentPaths: ["wiki/**/*.md"] });
  for (const file of files) put(root, file, "export {};\n");
  git(root, "add", "--", ...files);
  git(root, "commit", "--quiet", "-m", "files");
  return root;
}

test(
  "a note moved into a new folder of its content path passes in every move mode",
  async () => {
    const root = committedWith(["wiki/fender.md"]);
    expect(
      await afterMove(root, "wiki/fender.md", "wiki/gizmo/fender.md"),
    ).toEqual(new Map(moveModes.map((mode) => [mode, passed])));
  },
  processWatchdog(moveModes.length),
);

test(
  "a code file moved into a content folder judges the folders above it in every move mode",
  async () => {
    const root = committedWith(["wiki/fender/jazz.md", "src/apply.ts"]);
    const lines = refused([
      unknownPathLine("wiki", "wiki"),
      unknownPathLine("wiki/fender", "fender"),
    ]);
    expect(
      await afterMove(root, "src/apply.ts", "wiki/fender/apply.ts"),
    ).toEqual(new Map(moveModes.map((mode) => [mode, lines])));
  },
  processWatchdog(moveModes.length),
);
