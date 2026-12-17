import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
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

function repositoryWith(files: readonly string[] = []): string {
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
  git(root, "commit", "--quiet", "-m", "content paths");
  return root;
}

function linkNote(root: string, note: string): void {
  mkdirSync(join(root, "wiki"), { recursive: true });
  symlinkSync("../src/apply.ts", join(root, note));
}

async function givenStagedAndAgainst(
  root: string,
  given: string,
): Promise<NamesCheckResult[]> {
  return [
    await check(root, [given]),
    await check(root, ["--staged"]),
    await check(root, ["--against", "HEAD"]),
  ];
}

function expectJudged(
  results: readonly NamesCheckResult[],
  line: string,
): void {
  for (const [index, result] of results.entries()) {
    expect(result.code, `run ${index}`).toBe(1);
    expect(result.stderr, `run ${index}`).toContain(`${line}\n`);
  }
}

test(
  "a folder named like a note that holds code is judged when given as a path",
  async () => {
    const root = repositoryWith();
    put(root, "wiki/gizmo.md/apply.ts", "export {};\n");
    expectJudged(
      [await check(root, ["wiki/gizmo.md"])],
      unknownPathLine("wiki/gizmo.md", "gizmo"),
    );
  },
  processWatchdog(1),
);

test(
  "a symbolic link named like a note is judged in every mode",
  async () => {
    const root = repositoryWith(["src/apply.ts"]);
    linkNote(root, "wiki/fender.md");
    git(root, "add", "--", "wiki/fender.md");
    expectJudged(
      await givenStagedAndAgainst(root, "wiki/fender.md"),
      unknownPathLine("wiki/fender.md", "fender"),
    );
  },
  processWatchdog(3),
);

test(
  "a note that becomes a symbolic link is judged in --staged and --against",
  async () => {
    const root = repositoryWith(["src/apply.ts", "wiki/fender.md"]);
    git(root, "rm", "--quiet", "--", "wiki/fender.md");
    linkNote(root, "wiki/fender.md");
    git(root, "add", "--", "wiki/fender.md");
    expectJudged(
      [
        await check(root, ["--staged"]),
        await check(root, ["--against", "HEAD"]),
      ],
      unknownPathLine("wiki/fender.md", "fender"),
    );
  },
  processWatchdog(2),
);

test(
  "a submodule named like a note is judged in every mode",
  async () => {
    const other = repositoryWith();
    const root = repositoryWith();
    git(
      root,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "--quiet",
      other,
      "wiki/gizmo.md",
    );
    expectJudged(
      await givenStagedAndAgainst(root, "wiki/gizmo.md"),
      unknownPathLine("wiki/gizmo.md", "gizmo"),
    );
  },
  processWatchdog(3),
);

test(
  "a tool call that writes code under a content folder spelt in another case judges the folders above it",
  async () => {
    const root = repositoryWith();
    put(root, "wiki/fender/jazz.md", "# A note\n");
    mkdirSync(join(root, "Wiki/fender"), { recursive: true });
    const call = JSON.stringify({
      tool_name: "Write",
      tool_input: { file_path: join(root, "Wiki/fender/apply.ts") },
    });
    expectJudged(
      [await check(root, ["--tool-call"], () => Promise.resolve(call))],
      unknownPathLine("Wiki/fender", "fender"),
    );
  },
  processWatchdog(1),
);
