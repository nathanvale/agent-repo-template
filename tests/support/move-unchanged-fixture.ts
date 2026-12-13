import { join } from "node:path";
import {
  checkMoveUnchanged,
  checkoutSeams,
  type ContentReader,
  type FormatRunner,
  type GitCommandOutput,
  type GitCommandRunner,
  type MoveChangedLine,
  type MoveUnchangedResult,
} from "../../src/source-layout/source-layout.ts";

const ROOT = join(import.meta.dir, "../..");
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

export type Hunk = {
  readonly removed: readonly string[];
  readonly added: readonly string[];
};

export type Frame = {
  readonly open: readonly string[];
  readonly close: readonly string[];
};

export type TestFile = {
  readonly path: string;
  readonly basePath?: string;
};

export const testBody: Frame = {
  open: ['test("reads the thing", () => {'],
  close: ["});"],
};
export const spawnCall: Frame = {
  open: [
    "test(",
    '  "production entry runs as a CLI process for --help and for each refusal",',
    "  async () => {",
    "    const help = await spawnBounded(",
  ],
  close: [
    "      { cwd: ROOT, processGroup: true },",
    "    );",
    "    expect(help.exit).toBe(0);",
    "  },",
    ");",
  ],
};
export const templateText: Frame = {
  open: ['test("prints the table", () => {', "  const expected = `"],
  close: ["`;", "  expect(table()).toBe(expected);", "});"],
};
export const patchText: Frame = {
  open: ["diff --git a/src/thing.ts b/src/thing.ts", "@@ -1,2 +1,2 @@"],
  close: [" export {};"],
};

function testsDiff(file: TestFile, hunks: readonly Hunk[]): string {
  const basePath = file.basePath ?? file.path;
  const lines = [
    `diff --git a/${basePath} b/${file.path}`,
    "index 1111111..2222222 100644",
    `--- a/${basePath}`,
    `+++ b/${file.path}`,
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

function gitAnswering(
  diff: string,
  deleted: readonly string[],
  committed: readonly string[],
  renames = renamesOutput,
): GitCommandRunner {
  return (_root, args) => {
    const answer = (stdout: string): GitCommandOutput => ({
      exitCode: 0,
      signalCode: null,
      stdout,
      stderr: "",
    });
    if (args[0] === "merge-base") return answer(`${mergeBase}\n`);
    if (args[0] === "cat-file") {
      const path = args.at(-1)?.replace(/^HEAD:/, "") ?? "";
      return committed.includes(path)
        ? answer("blob\n")
        : { exitCode: 128, signalCode: null, stdout: "", stderr: "" };
    }
    if (args.includes("--diff-filter=D")) {
      return answer(deleted.map((path) => `${path}\0`).join(""));
    }
    if (args.at(-1) === "src") return answer(renames);
    if (args.at(-1) === "tests") return answer(diff);
    throw new Error(`unexpected git ${args.join(" ")}`);
  };
}

export function fileText(frame: Frame, lines: readonly string[]): string {
  return `${[...frame.open, ...lines, ...frame.close].join("\n")}\n`;
}

function contentsOf(
  file: TestFile,
  frame: Frame,
  hunks: readonly Hunk[],
): ContentReader {
  const base = fileText(
    frame,
    hunks.flatMap((hunk) => hunk.removed),
  );
  const heads = new Map<string, string>([
    [
      file.path,
      fileText(
        frame,
        hunks.flatMap((hunk) => hunk.added),
      ),
    ],
  ]);
  return (root, revision, path) => {
    if (root !== ROOT) {
      return Promise.resolve({ kind: "missing", cause: `root ${root}` });
    }
    const head = heads.get(path);
    if (revision.kind === "working-tree" && head !== undefined) {
      return Promise.resolve({ kind: "found", text: head });
    }
    if (
      revision.kind === "merge-base" &&
      revision.commit === mergeBase &&
      path === (file.basePath ?? file.path)
    ) {
      return Promise.resolve({ kind: "found", text: base });
    }
    return Promise.resolve({
      kind: "missing",
      cause: `${path} at ${JSON.stringify(revision)} is not in this case`,
    });
  };
}

export type Judged = {
  readonly file: TestFile;
  readonly frame: Frame;
  readonly hunks: readonly Hunk[];
  readonly readContent?: ContentReader;
  readonly format?: FormatRunner;
  readonly folds?: readonly string[];
  readonly deleted?: readonly string[];
  readonly committed?: readonly string[];
};

export async function judge({
  file,
  frame,
  hunks,
  committed = [],
  readContent = contentsOf(file, frame, hunks),
  format = checkoutSeams.format,
  folds = [],
  deleted = [],
}: Judged): Promise<MoveUnchangedResult> {
  return await checkMoveUnchanged(
    ROOT,
    "main",
    {
      runGit: gitAnswering(testsDiff(file, hunks), deleted, committed),
      readContent,
      format,
    },
    { folds },
  );
}

export async function diffFindings(
  diff: string,
): Promise<readonly MoveChangedLine[]> {
  const result = await checkMoveUnchanged(ROOT, "main", {
    runGit: gitAnswering(diff, [], [], ""),
    readContent: () =>
      Promise.resolve({ kind: "missing", cause: "no content is read" }),
    format: checkoutSeams.format,
  });
  if (result.kind === "unchanged") return [];
  if (result.kind !== "changed" || result.fileRefusals.length > 0)
    throw new Error(`unexpected move check: ${JSON.stringify(result)}`);
  return result.findings;
}

export function withCausesCutTo(
  result: MoveUnchangedResult,
  causeStart: string,
): MoveUnchangedResult {
  if (result.kind !== "changed") return result;
  return {
    ...result,
    fileRefusals: result.fileRefusals.map(({ file, cause }) => ({
      file,
      cause: cause.startsWith(causeStart) ? causeStart : cause,
    })),
  };
}

export function refusedWithEveryLine(
  file: TestFile,
  hunks: readonly Hunk[],
  refusalCause?: string,
): MoveUnchangedResult {
  return {
    kind: "changed",
    mergeBase,
    findings: hunks.flatMap((hunk) => [
      ...hunk.removed.map((line) => ({ file: file.path, line: `-${line}` })),
      ...hunk.added.map((line) => ({ file: file.path, line: `+${line}` })),
    ]),
    fileRefusals:
      refusalCause === undefined
        ? []
        : [{ file: file.path, cause: refusalCause }],
  };
}

export const testFile: TestFile = { path: "tests/thing.test.ts" };
export const patchFile: TestFile = {
  path: "tests/planted-faults/patches/thing.patch",
};
export const unchanged: MoveUnchangedResult = { kind: "unchanged", mergeBase };

export const argvOnOneLine = [
  '      [process.execPath, "run", "src/template-upgrade.ts", "--help"],',
];

export const argvWrapped = [
  "      [",
  "        process.execPath,",
  '        "run",',
  '        "src/template-upgrade/template-upgrade.ts",',
  '        "--help",',
  "      ],",
];

export const closedCallOnOneLine = ['  run("src/old-thing.ts", x);'];
export const closedCallWrapped = ["  run(", '    "src/thing/thing.ts", x);'];

export const renameOnlyHunks: readonly Hunk[] = [
  { removed: closedCallOnOneLine, added: closedCallWrapped },
];

export const unformatted: FormatRunner = (_root, _path, text) =>
  Promise.resolve({ kind: "formatted", text });

export type RefusalCase = {
  readonly edit: string;
  readonly file: TestFile;
  readonly frame: Frame;
  readonly hunks: readonly Hunk[];
  readonly refusalCause?: string;
};

export const literalBodies = [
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

export const literalQuotes = ['"', "'", "`"];
