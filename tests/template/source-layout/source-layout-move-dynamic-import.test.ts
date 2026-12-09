import { expect, test } from "bun:test";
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

test("move:unchanged drops a dynamic import line behind a patch hunk's diff prefix like a static import", async () => {
  expect(
    await judge({
      file: patchFile,
      frame: patchText,
      hunks: [
        {
          removed: ['-    import("./pin-commands.ts"),'],
          added: ['-    import("./pin/command.ts"),'],
        },
        {
          removed: ['+      import("./pin-commands.ts"),'],
          added: ['+      import("./pin/command.ts"),'],
        },
      ],
    }),
  ).toEqual(unchanged);
});

test("move:unchanged drops an awaited dynamic import line in a test file like a static import", async () => {
  expect(
    await judge({
      file: testFile,
      frame: testBody,
      hunks: [
        {
          removed: ['  await import("../src/old.ts");'],
          added: ['  await import("../src/thing/thing.ts");'],
        },
      ],
    }),
  ).toEqual(unchanged);
});

const judgedLineCases: readonly {
  readonly edit: string;
  readonly hunks: readonly Hunk[];
}[] = [
  {
    edit: "a dynamic import bound to a variable with a changed specifier",
    hunks: [
      {
        removed: ['  const m = await import("./x.ts");'],
        added: ['  const m = await import("./y.ts");'],
      },
    ],
  },
  {
    edit: "a dynamic import followed by a call with a changed argument",
    hunks: [
      {
        removed: ['  import("./x.ts").then(f),'],
        added: ['  import("./x.ts").then(g),'],
      },
    ],
  },
  {
    edit: "a dynamic import whose backtick specifier holds a substitution",
    hunks: [
      {
        removed: ["  await import(`./${a}.ts`);"],
        added: ["  await import(`./${b}.ts`);"],
      },
    ],
  },
];

test.each(judgedLineCases)(
  "move:unchanged judges and refuses $edit",
  async ({ hunks }) => {
    expect(await judge({ file: testFile, frame: testBody, hunks })).toEqual(
      refusedWithEveryLine(testFile, hunks),
    );
  },
);
