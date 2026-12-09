import { expect, test } from "bun:test";
import {
  checkMoveUnchanged,
  type GitCommandOutput,
  type GitCommandRunner,
  type MoveUnchangedResult,
} from "../../../src/source-layout/source-layout.ts";

const mergeBase = "abc1234";
const renamesOutput = [
  "R100",
  "src/old-thing.ts",
  "src/thing/thing.ts",
  "R100",
  "src/template-upgrade.ts",
  "src/template-upgrade/template-upgrade.ts",
  "",
].join("\0");

type Hunk = {
  readonly removed: readonly string[];
  readonly added: readonly string[];
};

function testsDiff(file: string, hunks: readonly Hunk[]): string {
  const lines = [
    `diff --git a/${file} b/${file}`,
    "index 1111111..2222222 100644",
    `--- a/${file}`,
    `+++ b/${file}`,
  ];
  for (const [index, hunk] of hunks.entries()) {
    lines.push(
      `@@ -${index * 20 + 1},${hunk.removed.length} +${index * 20 + 1},${hunk.added.length} @@`,
      ...hunk.removed.map((line) => `-${line}`),
      ...hunk.added.map((line) => `+${line}`),
    );
  }
  return `${lines.join("\n")}\n`;
}

function gitAnswering(diff: string): GitCommandRunner {
  return (_root, args) => {
    const answer = (stdout: string): GitCommandOutput => ({
      exitCode: 0,
      signalCode: null,
      stdout,
      stderr: "",
    });
    if (args[0] === "merge-base") return answer(`${mergeBase}\n`);
    if (args.at(-1) === "src") return answer(renamesOutput);
    if (args.at(-1) === "tests") return answer(diff);
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

function judge(file: string, hunks: readonly Hunk[]): MoveUnchangedResult {
  return checkMoveUnchanged(
    "/fake-root",
    "main",
    gitAnswering(testsDiff(file, hunks)),
  );
}

function refusedWithEveryLine(
  file: string,
  hunks: readonly Hunk[],
): MoveUnchangedResult {
  return {
    kind: "changed",
    mergeBase,
    findings: hunks.flatMap((hunk) => [
      ...hunk.removed.map((line) => ({ file, line: `-${line}` })),
      ...hunk.added.map((line) => ({ file, line: `+${line}` })),
    ]),
  };
}

const testFile = "tests/thing.test.ts";
const patchFile = "tests/planted-faults/patches/thing.patch";
const unchanged: MoveUnchangedResult = { kind: "unchanged", mergeBase };

const argvOnOneLine = [
  '      [process.execPath, "run", "src/template-upgrade.ts", "--help"],',
];
const argvWrapped = [
  "      [",
  "        process.execPath,",
  '        "run",',
  '        "src/template-upgrade/template-upgrade.ts",',
  '        "--help",',
  "      ],",
];

test("move:unchanged accepts a renamed spawn argument list the formatter wrapped to six lines with a trailing comma", () => {
  expect(
    judge(testFile, [{ removed: argvOnOneLine, added: argvWrapped }]),
  ).toEqual(unchanged);
});

type RefusalCase = {
  readonly edit: string;
  readonly file: string;
  readonly hunks: readonly Hunk[];
};

const refusalCases: readonly RefusalCase[] = [
  {
    edit: "a wrapped rename block that also changes a literal",
    file: testFile,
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
    hunks: [
      {
        removed: ["  // reads src/old-thing.ts,", "  expect(value).toBe(1);"],
        added: ["  // reads src/thing/thing.ts, expect(value).toBe(1);"],
      },
    ],
  },
  {
    edit: "a block comment beside a wrapped rename",
    file: testFile,
    hunks: [
      {
        removed: [
          '  run(/* reads src/old-thing.ts */ "x",',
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
    hunks: [
      {
        removed: ["  expect(text).toBe(`run ${`a,  b`} src/old-thing.ts`);"],
        added: ["  expect(text).toBe(`run ${`a, b`} src/thing/thing.ts`);"],
      },
    ],
  },
  {
    edit: "whitespace changed in a hunk that starts inside a template literal",
    file: testFile,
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
    hunks: [
      {
        removed: ['  "src/old-thing.ts"', "  line two"],
        added: ['  "src/thing/thing.ts" line two'],
      },
    ],
  },
  {
    edit: "a reformat that renames no path",
    file: testFile,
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
    hunks: [
      {
        removed: ['-  expect(read("src/old-thing.ts  one")).toBe(1);'],
        added: ['-  expect(read("src/thing/thing.ts one")).toBe(1);'],
      },
    ],
  },
];

test.each(refusalCases)("move:unchanged refuses $edit", ({ file, hunks }) => {
  expect(judge(file, hunks)).toEqual(refusedWithEveryLine(file, hunks));
});

const closedCallOnOneLine = ['  run("src/old-thing.ts", x);'];
const closedCallWrapped = ["  run(", '    "src/thing/thing.ts", x);'];

test("move:unchanged accepts a wrapped rename block whose literals all close", () => {
  expect(
    judge(testFile, [
      { removed: closedCallOnOneLine, added: closedCallWrapped },
    ]),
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
    literal: "a backtick",
    removed: ["  run(`src/old-thing.ts, x)"],
    added: ["  run(", "    `src/thing/thing.ts, x)"],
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
  "move:unchanged refuses a wrapped rename block holding an unterminated literal opened by $literal",
  ({ removed, added }) => {
    const hunks = [{ removed, added }];
    expect(judge(testFile, hunks)).toEqual(
      refusedWithEveryLine(testFile, hunks),
    );
  },
);

test("move:unchanged accepts a line comment marker inside a literal of a wrapped rename block", () => {
  expect(
    judge(testFile, [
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
    ]),
  ).toEqual(unchanged);
});

test("move:unchanged treats a renamed import line behind a patch hunk's diff prefix as an import edit", () => {
  expect(
    judge(patchFile, [
      {
        removed: ['-import { value } from "./old-thing.ts";'],
        added: ['-import { value } from "./thing/thing.ts";'],
      },
      {
        removed: ['+import { value } from "./old-thing.ts";'],
        added: ['+import { value } from "./thing/thing.ts";'],
      },
    ]),
  ).toEqual(unchanged);
});

const literalBodies = [
  "two  spaces",
  "comma before closer, ]",
  "comma before paren, )",
  "( padded )",
  "tab\there",
  String.raw`escaped \QUOTE quote  inside`,
  "{ brace , }",
  "trailing space ",
  "see http://x  /* y */",
];
const literalQuotes = ['"', "'", "`"];

test("property: move:unchanged keeps every literal byte for byte through a formatter wrap and refuses each literal edit", () => {
  let accepted = 0;
  let refused = 0;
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
      expect(
        judge(testFile, [
          {
            removed: oneLine(literalOf(escaped)),
            added: wrapped(literalOf(escaped)),
          },
        ]),
      ).toEqual(unchanged);
      accepted += 1;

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
        expect(judge(testFile, hunks)).toEqual(
          refusedWithEveryLine(testFile, hunks),
        );
        refused += 1;
      }
    }
  }
  expect(accepted).toBe(literalQuotes.length * literalBodies.length);
  expect(refused).toBe(literalQuotes.length * 10);
});
