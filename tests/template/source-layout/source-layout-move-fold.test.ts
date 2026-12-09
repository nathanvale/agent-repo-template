import { expect, test } from "bun:test";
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

const oldPath = "src/old-command.ts";
const newPath = "src/thing/command.ts";
const declaredFold = `${oldPath}=${newPath}`;
const notDeleted = `--fold ${declaredFold}: ${oldPath} is not deleted since the merge base`;
const notAtHead = `--fold ${declaredFold}: ${newPath} does not exist at head`;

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
      present: [newPath],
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
      present: [newPath],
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
    edit: "a fold's relative import specifier rewritten in a dynamic import",
    hunks: [
      {
        removed: ['  await import("./old-command.ts");'],
        added: ['  await import("./thing/command.ts");'],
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
        present: [newPath],
      }),
    ).toEqual(refusedWithEveryLine(testFile, hunks));
  },
);

type FoldState = {
  readonly deletedSinceBase: boolean;
  readonly existsAtHead: boolean;
  readonly refusals: readonly string[];
};

const foldStates: readonly FoldState[] = [
  { deletedSinceBase: true, existsAtHead: true, refusals: [] },
  { deletedSinceBase: false, existsAtHead: true, refusals: [notDeleted] },
  { deletedSinceBase: true, existsAtHead: false, refusals: [notAtHead] },
  {
    deletedSinceBase: false,
    existsAtHead: false,
    refusals: [notDeleted, notAtHead],
  },
];

test.each(foldStates)(
  "property: move:unchanged admits a fold only when its old path is deleted and its new path exists (deleted $deletedSinceBase, at head $existsAtHead)",
  async ({ deletedSinceBase, existsAtHead, refusals }) => {
    const result = await judge({
      file: testFile,
      frame: testBody,
      hunks: rewrite,
      folds: [declaredFold],
      deleted: deletedSinceBase ? [oldPath] : [],
      present: existsAtHead ? [newPath] : [],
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
        present: [newPath, "src/other.ts"],
      }),
    ).toEqual({ kind: "fold-refused", detail });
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
