import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import {
  checkMoveUnchanged,
  checkoutSeams,
} from "../../../src/source-layout/source-layout.ts";
import {
  type Hunk,
  judge,
  patchFile,
  patchText,
  refusedWithEveryLine,
  testBody,
  testFile,
  unchanged,
} from "../../support/move-unchanged-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import { commitIn, initRepository } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const oldPath = "src/old-command.ts";
const newPath = "src/thing/command.ts";
const declaredFold = `${oldPath}=${newPath}`;
const notDeleted = `--fold ${declaredFold}: ${oldPath} is not deleted since the merge base`;
const notAtHead = `--fold ${declaredFold}: ${newPath} is not a file committed at HEAD`;

const rewrite: readonly Hunk[] = [
  {
    removed: ['  run("src/old-command.ts", x);'],
    added: ['  run("src/thing/command.ts", x);'],
  },
];

test("move:unchanged accepts a deleted path rewritten to its declared fold", async () => {
  expect(
    await judge({
      file: testFile,
      frame: testBody,
      hunks: rewrite,
      folds: [declaredFold],
      deleted: [oldPath],
      committed: [newPath],
    }),
  ).toEqual(unchanged);
});

test("move:unchanged accepts a planted-fault patch header rewritten to its declared fold", async () => {
  expect(
    await judge({
      file: patchFile,
      frame: patchText,
      hunks: [
        {
          removed: [
            "diff --git a/src/old-command.ts b/src/old-command.ts",
            "--- a/src/old-command.ts",
            "+++ b/src/old-command.ts",
          ],
          added: [
            "diff --git a/src/thing/command.ts b/src/thing/command.ts",
            "--- a/src/thing/command.ts",
            "+++ b/src/thing/command.ts",
          ],
        },
      ],
      folds: [declaredFold],
      deleted: [oldPath],
      committed: [newPath],
    }),
  ).toEqual(unchanged);
});

type FoldRefusalCase = {
  readonly edit: string;
  readonly hunks: readonly Hunk[];
  readonly folds: readonly string[];
};

const changedLineCases: readonly FoldRefusalCase[] = [
  {
    edit: "a rewrite to a fold target with no --fold",
    hunks: rewrite,
    folds: [],
  },
  {
    edit: "a declared fold plus one other changed byte in the same block",
    hunks: [
      {
        removed: ['  run("src/old-command.ts", x);'],
        added: ['  run("src/thing/command.ts", y);'],
      },
    ],
    folds: [declaredFold],
  },
  {
    edit: "a fold's file name rewritten without its folder",
    hunks: [
      {
        removed: ['  run("old-command.ts", x);'],
        added: ['  run("command.ts", x);'],
      },
    ],
    folds: [declaredFold],
  },
  {
    edit: "a fold's relative path rewritten on a line that is not an import",
    hunks: [
      {
        removed: ['  run("./old-command.ts", x);'],
        added: ['  run("./thing/command.ts", x);'],
      },
    ],
    folds: [declaredFold],
  },
];

test.each(changedLineCases)(
  "move:unchanged refuses $edit",
  async ({ hunks, folds }) => {
    expect(
      await judge({
        file: testFile,
        frame: testBody,
        hunks,
        folds,
        deleted: [oldPath],
        committed: [newPath],
      }),
    ).toEqual(refusedWithEveryLine(testFile, hunks));
  },
);

type FoldState = {
  readonly deletedSinceBase: boolean;
  readonly committedAtHead: boolean;
  readonly refusals: readonly string[];
};

const foldStates: readonly FoldState[] = [
  { deletedSinceBase: true, committedAtHead: true, refusals: [] },
  { deletedSinceBase: false, committedAtHead: true, refusals: [notDeleted] },
  { deletedSinceBase: true, committedAtHead: false, refusals: [notAtHead] },
  {
    deletedSinceBase: false,
    committedAtHead: false,
    refusals: [notDeleted, notAtHead],
  },
];

test.each(foldStates)(
  "property: move:unchanged admits a fold only when its old path is deleted and its new path is committed at HEAD (deleted $deletedSinceBase, at HEAD $committedAtHead)",
  async ({ deletedSinceBase, committedAtHead, refusals }) => {
    const result = await judge({
      file: testFile,
      frame: testBody,
      hunks: rewrite,
      folds: [declaredFold],
      deleted: deletedSinceBase ? [oldPath] : [],
      committed: committedAtHead ? [newPath] : [],
    });
    expect(result).toEqual(
      refusals.length === 0
        ? unchanged
        : { kind: "fold-refused", detail: refusals.join("; ") },
    );
  },
);

test.each([
  {
    edit: "a fold with no equals sign",
    folds: [oldPath],
    detail: `--fold "${oldPath}" is not <old path>=<new path>`,
  },
  {
    edit: "a fold with an empty new path",
    folds: [`${oldPath}=`],
    detail: `--fold "${oldPath}=" is not <old path>=<new path>`,
  },
  {
    edit: "a fold with two equals signs",
    folds: [`${declaredFold}=src/other.ts`],
    detail: `--fold "${declaredFold}=src/other.ts" is not <old path>=<new path>`,
  },
  {
    edit: "two folds naming one old path",
    folds: [declaredFold, `${oldPath}=src/other.ts`],
    detail: `--fold names ${oldPath} more than once`,
  },
])(
  "move:unchanged refuses $edit before judging any line",
  async ({ folds, detail }) => {
    expect(
      await judge({
        file: testFile,
        frame: testBody,
        hunks: rewrite,
        folds,
        deleted: [oldPath],
        committed: [newPath, "src/other.ts"],
      }),
    ).toEqual({ kind: "fold-refused", detail });
  },
);

const pathShapes = [
  { shape: "an absolute path", bend: (path: string) => `/${path}` },
  { shape: "a leading .. segment", bend: (path: string) => `../${path}` },
  { shape: "an inner .. segment", bend: (path: string) => `src/../${path}` },
  { shape: "a leading . segment", bend: (path: string) => `./${path}` },
  { shape: "an inner . segment", bend: (path: string) => `src/./${path}` },
  {
    shape: "a doubled slash",
    bend: (path: string) => path.replace("/", "//"),
  },
];

const bentFolds = pathShapes.flatMap(({ shape, bend }) => [
  { shape, side: "old", oldPath: bend(oldPath), newPath, bent: bend(oldPath) },
  { shape, side: "new", oldPath, newPath: bend(newPath), bent: bend(newPath) },
]);

test.each(bentFolds)(
  "property: move:unchanged refuses a fold whose $side path has $shape, even when git would admit it",
  async ({ oldPath: declaredOld, newPath: declaredNew, bent }) => {
    const text = `${declaredOld}=${declaredNew}`;
    expect(
      await judge({
        file: testFile,
        frame: testBody,
        hunks: [
          {
            removed: [`  run("${declaredOld}", x);`],
            added: [`  run("${declaredNew}", x);`],
          },
        ],
        folds: [text],
        deleted: [declaredOld],
        committed: [declaredNew],
      }),
    ).toEqual({
      kind: "fold-refused",
      detail: `--fold ${JSON.stringify(text)}: ${bent} is not a repository-relative path in normal form`,
    });
  },
);

test("checkMoveUnchanged returns a git-failed refusal when reading deletions for a declared fold fails", async () => {
  const failed = await checkMoveUnchanged(
    "/fake-root",
    "main",
    {
      ...checkoutSeams,
      runGit: (_cwd, args) => {
        if (args[0] === "merge-base") {
          return {
            exitCode: 0,
            signalCode: null,
            stdout: "abc1234\n",
            stderr: "",
          };
        }
        if (args.includes("--diff-filter=D")) {
          return {
            exitCode: 128,
            signalCode: null,
            stdout: "",
            stderr: "fatal: bad deletion diff",
          };
        }
        return { exitCode: 0, signalCode: null, stdout: "", stderr: "" };
      },
    },
    { folds: ["src/old-thing.ts=src/thing/command.ts"] },
  );

  expect(failed).toEqual({
    kind: "git-failed",
    detail: "fatal: bad deletion diff",
  });
});

const created: string[] = [];

afterEach(async () => {
  for (const root of created.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

function foldRepository(): { readonly root: string; readonly base: string } {
  const root = testFolder("source-layout-move-fold-");
  created.push(root);
  initRepository(root);
  const pathRef = (path: string) =>
    `test("names file", () => {\n  run("${path}", x);\n});\n`;
  const base = commitIn(root, "chore: base", {
    [oldPath]: "export const value = 1;\n",
    [testFile.path]: pathRef(oldPath),
  }).sha;
  commitIn(root, "refactor: fold the old command", {
    [oldPath]: null,
    [testFile.path]: pathRef(newPath),
  });
  return { root, base };
}

test("move:unchanged reads a fold's new path from the HEAD commit, so an untracked file there is refused and a committed one admitted", async () => {
  const { root, base } = foldRepository();
  write(root, newPath, "export function command(): void {}\n");
  const folded = { folds: [declaredFold] };

  expect(await checkMoveUnchanged(root, base, checkoutSeams, folded)).toEqual({
    kind: "fold-refused",
    detail: notAtHead,
  });

  commitIn(root, "refactor: commit the fold target", {
    [newPath]: "export function command(): void {}\n",
  });
  expect(await checkMoveUnchanged(root, base, checkoutSeams, folded)).toEqual({
    kind: "unchanged",
    mergeBase: base,
  });
});

test("move:unchanged refuses a fold whose new path is a folder committed at HEAD", async () => {
  const { root, base } = foldRepository();
  commitIn(root, "refactor: commit the fold target", {
    [newPath]: "export function command(): void {}\n",
  });
  const folder = "src/thing";

  expect(
    await checkMoveUnchanged(root, base, checkoutSeams, {
      folds: [`${oldPath}=${folder}`],
    }),
  ).toEqual({
    kind: "fold-refused",
    detail: `--fold ${oldPath}=${folder}: ${folder} is not a file committed at HEAD`,
  });
});
