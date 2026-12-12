import { expect, test } from "bun:test";
import type {
  ContentReader,
  FormatRunner,
  MoveUnchangedResult,
} from "../../../src/source-layout/source-layout.ts";
import {
  argvOnOneLine,
  argvWrapped,
  closedCallOnOneLine,
  closedCallWrapped,
  fileText,
  literalBodies,
  literalQuotes,
  judge,
  patchFile,
  patchText,
  renameOnlyHunks,
  type RefusalCase,
  refusedWithEveryLine,
  spawnCall,
  templateText,
  testBody,
  testFile,
  unchanged,
  unformatted,
  withCausesCutTo,
} from "../../support/move-unchanged-fixture.ts";

test("move:unchanged accepts, through the real Biome, a renamed spawn argument list the formatter wrapped to six lines with a trailing comma", async () => {
  expect(
    await judge({
      file: testFile,
      frame: spawnCall,
      hunks: [{ removed: argvOnOneLine, added: argvWrapped }],
    }),
  ).toEqual(unchanged);
});

const refusalCases: readonly RefusalCase[] = [
  {
    edit: "a wrapped rename block that also changes a literal",
    file: testFile,
    frame: spawnCall,
    hunks: [
      {
        removed: argvOnOneLine,
        added: argvWrapped.map((line) => line.replace("--help", "--version")),
      },
    ],
  },
  {
    edit: "whitespace changed inside a string literal beside a rename",
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: ['  expect(command).toBe("run  src/old-thing.ts");'],
        added: ['  expect(command).toBe("run src/thing/thing.ts");'],
      },
    ],
  },
  {
    edit: "an assertion folded into a renamed line comment",
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: ["  // reads src/old-thing.ts,", "  expect(value).toBe(1);"],
        added: ["  // reads src/thing/thing.ts, expect(value).toBe(1);"],
      },
    ],
  },
  {
    edit: "a block comment's bytes changed beside a wrapped rename",
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: [
          '  run(/* reads  src/old-thing.ts */ "x",',
          '    "y",',
          "  );",
        ],
        added: ['  run(/* reads src/thing/thing.ts */ "x", "y");'],
      },
    ],
  },
  {
    edit: "a regex literal holding a quote before a changed literal",
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: [
          "  ok(/'/.test(read(\"src/old-thing.ts\")), mode === 'a,  b');",
        ],
        added: [
          "  ok(/'/.test(read(\"src/thing/thing.ts\")), mode === 'a, b');",
        ],
      },
    ],
  },
  {
    edit: "a comma dropped before a closer inside a string literal beside a rename",
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: ['  expect(text).toBe("[a, ] src/old-thing.ts");'],
        added: ['  expect(text).toBe("[a] src/thing/thing.ts");'],
      },
    ],
  },
  {
    edit: "whitespace changed on the second line of a template literal",
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: [
          "  expect(text).toBe(`first src/old-thing.ts",
          "  second,  line`);",
        ],
        added: [
          "  expect(text).toBe(`first src/thing/thing.ts",
          "  second, line`);",
        ],
      },
    ],
  },
  {
    edit: "whitespace changed inside a nested template literal",
    file: testFile,
    frame: testBody,
    hunks: [
      {
        removed: ["  expect(text).toBe(`run ${`a,  b`} src/old-thing.ts`);"],
        added: ["  expect(text).toBe(`run ${`a, b`} src/thing/thing.ts`);"],
      },
    ],
  },
  {
    edit: "a changed byte inside a multi-line template literal whose backticks sit outside the hunk",
    file: testFile,
    frame: templateText,
    hunks: [
      {
        removed: ['  ["src/old-thing.ts",  1]'],
        added: ['  ["src/thing/thing.ts", 1]'],
      },
    ],
  },
  {
    edit: "two lines inside a multi-line template literal joined into one beside a rename",
    file: testFile,
    frame: templateText,
    hunks: [
      {
        removed: ['  ["src/old-thing.ts",', "  1]"],
        added: ['  ["src/thing/thing.ts", 1]'],
      },
    ],
  },
  {
    edit: "whitespace changed in a hunk that starts inside a template literal",
    file: testFile,
    frame: templateText,
    hunks: [
      {
        removed: ['  "src/old-thing.ts",', "  two  spaces"],
        added: ['  "src/thing/thing.ts",', "  two spaces"],
      },
    ],
  },
  {
    edit: "two lines joined in a hunk that starts inside a template literal",
    file: testFile,
    frame: templateText,
    hunks: [
      {
        removed: ['  "src/old-thing.ts"', "  line two"],
        added: ['  "src/thing/thing.ts" line two'],
      },
    ],
  },
  {
    edit: "a reformat that renames no path in a file whose other hunk is a rewrapped rename",
    file: testFile,
    frame: testBody,
    hunks: [
      { removed: closedCallOnOneLine, added: closedCallWrapped },
      {
        removed: ["  run(", '    "src/other.ts", y);'],
        added: ['  run("src/other.ts", y);'],
      },
    ],
  },
  {
    edit: "a reformat that renames no path",
    file: testFile,
    frame: spawnCall,
    hunks: [
      {
        removed: ['      [process.execPath, "run", "src/other.ts", "--help"],'],
        added: argvWrapped.map((line) =>
          line.replace(
            "src/template-upgrade/template-upgrade.ts",
            "src/other.ts",
          ),
        ),
      },
    ],
  },
  {
    edit: "a changed literal on a non-import patch line beside a rename",
    file: patchFile,
    frame: patchText,
    hunks: [
      {
        removed: ['-  expect(read("src/old-thing.ts  one")).toBe(1);'],
        added: ['-  expect(read("src/thing/thing.ts one")).toBe(1);'],
      },
    ],
    refusalCause: `Biome could not format ${patchFile.path}: The content was not formatted because the path`,
  },
];

test.each(refusalCases)(
  "move:unchanged refuses $edit",
  async ({ file, frame, hunks, refusalCause }) => {
    const result = await judge({ file, frame, hunks });
    expect(
      refusalCause === undefined
        ? result
        : withCausesCutTo(result, refusalCause),
    ).toEqual(refusedWithEveryLine(file, hunks, refusalCause));
  },
);

test("move:unchanged accepts a wrapped rename block whose literals all close", async () => {
  expect(
    await judge({
      file: testFile,
      frame: testBody,
      hunks: [{ removed: closedCallOnOneLine, added: closedCallWrapped }],
    }),
  ).toEqual(unchanged);
});

test("move:unchanged reads the base content from a renamed test file's old path", async () => {
  expect(
    await judge({
      file: { path: "tests/thing/thing.test.ts", basePath: testFile.path },
      frame: testBody,
      hunks: [{ removed: closedCallOnOneLine, added: closedCallWrapped }],
    }),
  ).toEqual(unchanged);
});

type UnterminatedCase = {
  readonly literal: string;
  readonly removed: readonly string[];
  readonly added: readonly string[];
};

const unterminatedCases: readonly UnterminatedCase[] = [
  {
    literal: "a double quote",
    removed: ['  run("src/old-thing.ts, x)'],
    added: ["  run(", '    "src/thing/thing.ts, x)'],
  },
  {
    literal: "a single quote",
    removed: ["  run('src/old-thing.ts, x)"],
    added: ["  run(", "    'src/thing/thing.ts, x)"],
  },
  {
    literal: "an escaped double quote at the end of a line",
    removed: ['  run("src/old-thing.ts", "a\\"'],
    added: ["  run(", '    "src/thing/thing.ts",', '    "a\\"'],
  },
];

test.each(unterminatedCases)(
  "move:unchanged refuses a wrapped rename block inside a multi-line template literal holding an unterminated literal opened by $literal",
  async ({ removed, added }) => {
    const hunks = [{ removed, added }];
    expect(await judge({ file: testFile, frame: templateText, hunks })).toEqual(
      refusedWithEveryLine(testFile, hunks),
    );
  },
);

test("move:unchanged refuses a wrapped rename block holding an unterminated backtick, naming the parse failure", async () => {
  const hunks = [
    {
      removed: ["  run(`src/old-thing.ts, x)"],
      added: ["  run(", "    `src/thing/thing.ts, x)"],
    },
  ];
  const parseFailure = `Biome could not format ${testFile.path}:`;
  expect(
    withCausesCutTo(
      await judge({ file: testFile, frame: testBody, hunks }),
      parseFailure,
    ),
  ).toEqual(refusedWithEveryLine(testFile, hunks, parseFailure));
});

test("move:unchanged accepts a line comment marker inside a literal of a wrapped rename block", async () => {
  expect(
    await judge({
      file: testFile,
      frame: spawnCall,
      hunks: [
        {
          removed: [
            '      [process.execPath, "src/old-thing.ts", "http://x/*y*/"],',
          ],
          added: [
            "      [",
            "        process.execPath,",
            '        "src/thing/thing.ts",',
            '        "http://x/*y*/",',
            "      ],",
          ],
        },
      ],
    }),
  ).toEqual(unchanged);
});

test("move:unchanged treats a renamed import line behind a patch hunk's diff prefix as an import edit", async () => {
  expect(
    await judge({
      file: patchFile,
      frame: patchText,
      hunks: [
        {
          removed: ['-import { value } from "./old-thing.ts";'],
          added: ['-import { value } from "./thing/thing.ts";'],
        },
        {
          removed: ['+import { value } from "./old-thing.ts";'],
          added: ['+import { value } from "./thing/thing.ts";'],
        },
      ],
    }),
  ).toEqual(unchanged);
});

test("move:unchanged drops import lines from both sides of a moved test file before comparing", async () => {
  const movedFile = {
    path: "tests/thing/thing.test.ts",
    basePath: testFile.path,
  };
  const withImport = (from: string, lines: readonly string[]) =>
    `import { value } from "${from}";\n${fileText(testBody, lines)}`;
  const contents: ContentReader = (_root, revision) =>
    Promise.resolve({
      kind: "found",
      text:
        revision.kind === "working-tree"
          ? withImport("../../src/thing/thing.ts", closedCallWrapped)
          : withImport("../src/old-thing.ts", closedCallOnOneLine),
    });
  expect(
    await judge({
      file: movedFile,
      frame: testBody,
      hunks: renameOnlyHunks,
      readContent: contents,
    }),
  ).toEqual(unchanged);
});

test("move:unchanged keeps a renamed block and names the cause when the formatter fails", async () => {
  const failure: Awaited<ReturnType<FormatRunner>> = {
    kind: "failed",
    cause:
      "Biome could not format tests/thing.test.ts: timed out after 30000 ms",
  };
  const sameBytesRenamed: ContentReader = (_root, revision) =>
    Promise.resolve({
      kind: "found",
      text: fileText(
        testBody,
        revision.kind === "working-tree"
          ? ['  run("src/thing/thing.ts", x);']
          : closedCallOnOneLine,
      ),
    });
  expect(
    await judge({
      file: testFile,
      frame: testBody,
      hunks: renameOnlyHunks,
      readContent: sameBytesRenamed,
      format: unformatted,
    }),
  ).toEqual(unchanged);
  expect(
    await judge({
      file: testFile,
      frame: testBody,
      hunks: renameOnlyHunks,
      readContent: sameBytesRenamed,
      format: () => Promise.resolve(failure),
    }),
  ).toEqual(refusedWithEveryLine(testFile, renameOnlyHunks, failure.cause));
});

test("move:unchanged keeps a renamed block and names the cause when the test file is missing", async () => {
  const missing: ContentReader = (_root, revision, path) =>
    Promise.resolve(
      revision.kind === "working-tree"
        ? { kind: "missing", cause: `${path} is missing from the working tree` }
        : { kind: "found", text: fileText(testBody, closedCallOnOneLine) },
    );
  expect(
    await judge({
      file: testFile,
      frame: testBody,
      hunks: renameOnlyHunks,
      readContent: missing,
    }),
  ).toEqual(
    refusedWithEveryLine(
      testFile,
      renameOnlyHunks,
      `${testFile.path} is missing from the working tree`,
    ),
  );
});

test("property: move:unchanged keeps every literal byte for byte through a formatter wrap and refuses each literal edit", async () => {
  const accepted: Promise<MoveUnchangedResult>[] = [];
  const refused: Promise<
    readonly [MoveUnchangedResult, MoveUnchangedResult]
  >[] = [];
  for (const quote of literalQuotes) {
    for (const body of literalBodies) {
      const escaped = body.replaceAll("QUOTE", quote);
      const literalOf = (text: string) => `${quote}${text}${quote}`;
      const oneLine = (literal: string) => [
        `      [process.execPath, "src/old-thing.ts", ${literal}],`,
      ];
      const wrapped = (literal: string) => [
        "      [",
        "        process.execPath,",
        '        "src/thing/thing.ts",',
        `        ${literal},`,
        "      ],",
      ];
      accepted.push(
        judge({
          file: testFile,
          frame: spawnCall,
          hunks: [
            {
              removed: oneLine(literalOf(escaped)),
              added: wrapped(literalOf(escaped)),
            },
          ],
        }),
      );

      const edits = [
        escaped.replace(/\s+/g, " "),
        escaped.replace(/,\s*([)\]}])/, "$1"),
        escaped.replace(/([([{])\s+/, "$1"),
        escaped.trimEnd(),
      ].filter((edit) => edit !== escaped);
      for (const edit of new Set(edits)) {
        const hunks = [
          {
            removed: oneLine(literalOf(escaped)),
            added: wrapped(literalOf(edit)),
          },
        ];
        refused.push(
          judge({ file: testFile, frame: spawnCall, hunks }).then(
            (result) =>
              [result, refusedWithEveryLine(testFile, hunks)] as const,
          ),
        );
      }
    }
  }
  expect(await Promise.all(accepted)).toEqual(accepted.map(() => unchanged));
  for (const [result, expected] of await Promise.all(refused)) {
    expect(result).toEqual(expected);
  }
  expect(accepted).toHaveLength(literalQuotes.length * literalBodies.length);
  expect(refused).toHaveLength(literalQuotes.length * 10);
});
