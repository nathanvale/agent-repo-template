import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { NamesCheckResult } from "../../../scripts/check-names.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  check,
  namesCheckFixture,
  put,
  unknownPathLine,
} from "./names-check-fixture.ts";

const { plainWordsRepository } = namesCheckFixture();

const passed: NamesCheckResult = { code: 0, stderr: "" };

function refused(lines: readonly string[]): NamesCheckResult {
  return { code: 1, stderr: lines.map((line) => `${line}\n`).join("") };
}

const moveModes = ["<path>", "--staged", "--against"];

async function afterChange(
  root: string,
  change: () => void,
  given: string,
): Promise<Map<string, NamesCheckResult>> {
  change();
  return new Map([
    ["<path>", await check(root, [given])],
    ["--staged", await check(root, ["--staged"])],
    ["--against", await check(root, ["--against", "HEAD"])],
  ]);
}

function afterMove(
  root: string,
  from: string,
  to: string,
  given = to,
): Promise<Map<string, NamesCheckResult>> {
  return afterChange(
    root,
    () => {
      mkdirSync(dirname(join(root, to)), { recursive: true });
      git(root, "mv", "--", from, to);
    },
    given,
  );
}

function committedWith(files: readonly string[]): string {
  const root = plainWordsRepository();
  put(
    root,
    publicSurfaceFile,
    JSON.stringify({
      exports: ["src/*.ts"],
      consumedExports: [],
      importers: [],
      contentPaths: ["wiki/**/*.md"],
    }),
  );
  for (const file of files) put(root, file, "export {};\n");
  git(root, "add", "--", publicSurfaceFile, ...files);
  git(root, "commit", "--quiet", "-m", "files");
  return root;
}

test(
  "a note moved into a new folder of its content path passes in every move mode",
  async () => {
    const root = committedWith(["wiki/fender.md"]);
    expect(
      await afterMove(root, "wiki/fender.md", "wiki/gizmo/fender.md"),
    ).toEqual(inEveryMoveMode(passed));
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
    ).toEqual(inEveryMoveMode(lines));
  },
  processWatchdog(moveModes.length),
);

function inEveryMoveMode(result: NamesCheckResult) {
  return new Map(moveModes.map((mode) => [mode, result]));
}

const contentFolderLines = refused([
  unknownPathLine("wiki", "wiki"),
  unknownPathLine("wiki/fender", "fender"),
]);

test(
  "a note renamed to a code file judges the folders above it in every move mode",
  async () => {
    const root = committedWith(["wiki/fender/apply.md"]);
    expect(
      await afterMove(root, "wiki/fender/apply.md", "wiki/fender/apply.ts"),
    ).toEqual(inEveryMoveMode(contentFolderLines));
  },
  processWatchdog(moveModes.length),
);

test(
  "a content folder renamed outside its content path is judged in every move mode",
  async () => {
    const root = committedWith(["wiki/fender/jazz.md"]);
    const moved = "notes/fender/jazz.md";
    expect(await afterMove(root, "wiki/fender", "notes/fender", moved)).toEqual(
      inEveryMoveMode(
        refused([
          unknownPathLine("notes", "notes"),
          unknownPathLine("notes/fender", "fender"),
          unknownPathLine(moved, "jazz"),
        ]),
      ),
    );
  },
  processWatchdog(moveModes.length),
);

test(
  "a note copied to a code file judges the folders above it in every move mode",
  async () => {
    const root = committedWith(["wiki/fender/apply.md"]);
    const copy = "wiki/fender/apply.ts";
    expect(
      await afterChange(
        root,
        () => {
          put(root, copy, "export {};\n");
          git(root, "add", "--", copy);
        },
        copy,
      ),
    ).toEqual(inEveryMoveMode(contentFolderLines));
  },
  processWatchdog(moveModes.length),
);

test(
  "a deleted note and an added code file judge the folders above it in every move mode",
  async () => {
    const root = committedWith(["wiki/fender/apply.md"]);
    const added = "wiki/fender/apply.ts";
    expect(
      await afterChange(
        root,
        () => {
          git(root, "rm", "--quiet", "--", "wiki/fender/apply.md");
          put(root, added, "export {};\n");
          git(root, "add", "--", added);
        },
        added,
      ),
    ).toEqual(inEveryMoveMode(contentFolderLines));
  },
  processWatchdog(moveModes.length),
);

test(
  "a code folder moved over a content-only folder of the same name judges it in every move mode",
  async () => {
    const root = committedWith([
      "wiki/mutation/jazz.md",
      "lib/mutation/apply.ts",
    ]);
    const results = await afterMove(
      root,
      "lib/mutation/apply.ts",
      "wiki/mutation/apply.ts",
    );
    for (const mode of moveModes) {
      expect(results.get(mode)?.code, mode).toBe(1);
      expect(results.get(mode)?.stderr, mode).toContain(
        'wiki/mutation uses "mutation"',
      );
    }
  },
  processWatchdog(moveModes.length),
);
