import { expect, test } from "bun:test";
import {
  checkMoveUnchanged,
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
    const answer = (stdout: string) => ({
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

test("move:unchanged refuses a wrapped rename block that also changes a literal", () => {
  const hunks = [
    {
      removed: argvOnOneLine,
      added: argvWrapped.map((line) => line.replace("--help", "--version")),
    },
  ];
  expect(judge(testFile, hunks)).toEqual(refusedWithEveryLine(testFile, hunks));
});

test("move:unchanged refuses whitespace changed inside a string literal beside a rename", () => {
  const hunks = [
    {
      removed: ['  expect(command).toBe("run  src/old-thing.ts");'],
      added: ['  expect(command).toBe("run src/thing/thing.ts");'],
    },
  ];
  expect(judge(testFile, hunks)).toEqual(refusedWithEveryLine(testFile, hunks));
});

test("move:unchanged refuses an assertion folded into a renamed comment line", () => {
  const hunks = [
    {
      removed: ["  // reads src/old-thing.ts", "  expect(value).toBe(1);"],
      added: ["  // reads src/thing/thing.ts expect(value).toBe(1);"],
    },
  ];
  expect(judge(testFile, hunks)).toEqual(refusedWithEveryLine(testFile, hunks));
});

test("move:unchanged refuses a comma dropped before a closer inside a string literal beside a rename", () => {
  const hunks = [
    {
      removed: ['  expect(text).toBe("[a, ] src/old-thing.ts");'],
      added: ['  expect(text).toBe("[a] src/thing/thing.ts");'],
    },
  ];
  expect(judge(testFile, hunks)).toEqual(refusedWithEveryLine(testFile, hunks));
});

test("move:unchanged refuses a reformat that renames no path", () => {
  const hunks = [
    {
      removed: ['      [process.execPath, "run", "src/other.ts", "--help"],'],
      added: [
        "      [",
        "        process.execPath,",
        '        "run",',
        '        "src/other.ts",',
        '        "--help",',
        "      ],",
      ],
    },
  ];
  expect(judge(testFile, hunks)).toEqual(refusedWithEveryLine(testFile, hunks));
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

test("move:unchanged refuses a changed literal on a non-import patch line beside a rename", () => {
  const hunks = [
    {
      removed: ['-  expect(read("src/old-thing.ts  one")).toBe(1);'],
      added: ['-  expect(read("src/thing/thing.ts one")).toBe(1);'],
    },
  ];
  expect(judge(patchFile, hunks)).toEqual(
    refusedWithEveryLine(patchFile, hunks),
  );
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
  expect(refused).toBe(literalQuotes.length * 9);
});
