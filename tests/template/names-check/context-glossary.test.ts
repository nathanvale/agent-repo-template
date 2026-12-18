import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { mapProblems, glossaryFilesOf } from "../../../scripts/glossary-map.ts";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
  termUseProblems,
  trackedFiles,
  trackedTexts,
} from "../../../scripts/glossary.ts";
import { readRepositoryGlossary } from "../../../scripts/repository-glossary.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import {
  check,
  glossary,
  namesCheckFixture,
  put,
  thrownBy,
} from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();

const stateGlossaryPath = "src/state/GLOSSARY.md";
const stateGlossary = `# State glossary

This file holds the words of the state context; \`GLOSSARY-MAP.md\` lists every glossary.

**State add-on**:
The add-on that owns the journal and the state a changing command works in.

**supersedeUnresolved**:
A changing command's promise that it is safe to run again.
_Avoid_: reclaim
`;

function mapOf(rows: readonly string[]): string {
  return [
    "# Glossary map",
    "",
    "| Glossary | Owns | Where |",
    "| --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

const stateRow = `| State add-on | State words | [${stateGlossaryPath}](${stateGlossaryPath}) |`;

function splitRepository(
  files: Record<string, string>,
  extraMapRows: readonly string[] = [],
  surfaceExports: readonly string[] = [],
): string {
  const root = emptyRepository();
  put(root, "GLOSSARY.md", glossary);
  put(
    root,
    "GLOSSARY-MAP.md",
    mapOf([
      "| Template | Root words | [GLOSSARY.md](GLOSSARY.md) |",
      ...extraMapRows,
    ]),
  );
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(
    root,
    publicSurfaceFile,
    JSON.stringify({
      exports: surfaceExports,
      consumedExports: [],
      importers: [],
    }),
  );
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  git(
    root,
    "add",
    "--",
    "GLOSSARY.md",
    "GLOSSARY-MAP.md",
    recordedHitsFile,
    publicSurfaceFile,
    ...Object.keys(files),
  );
  git(root, "commit", "--quiet", "-m", "split glossaries");
  return root;
}

function mapIn(root: string): string {
  return readFileSync(join(root, "GLOSSARY-MAP.md"), "utf8");
}

test("CG.a glossaryFilesOf returns the linked GLOSSARY.md paths in order", () => {
  const map = mapOf([
    "| Template | Root words | [GLOSSARY.md](GLOSSARY.md) |",
    stateRow,
    "| Kernel | Kernel words | [Kernel](https://example.test/GLOSSARY.md) |",
    "| Contract | No word. External | [Authority](docs/agents/cli-kernel.md) |",
  ]);
  expect(glossaryFilesOf(map)).toEqual(["GLOSSARY.md", stateGlossaryPath]);
});

test("CG.b a term defined only in a context glossary counts as defined, and context glossaries are not read as uses", () => {
  const root = splitRepository(
    {
      [stateGlossaryPath]: stateGlossary,
      "docs/notes.md":
        "A planted fault, a recorded hit and the state add-on.\n",
    },
    [stateRow],
  );
  const loaded = readRepositoryGlossary(root);
  const texts = trackedTexts(root);
  expect(texts).not.toContain(stateGlossary);
  expect(Array.from(termUseProblems(loaded, texts, []), String)).toEqual([
    `"supersedeUnresolved" appears in no tracked file outside the glossary files. Repair: use it, remove it from ${stateGlossaryPath}, or record it in ${recordedUnusedTermsFile} with the ticket that will use it. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#unused-term)`,
  ]);
  expect(
    termUseProblems(loaded, texts, [
      { term: "supersedeUnresolved", reason: "Not used yet.", ticket: "MAG-1" },
    ]),
  ).toEqual([]);
});

const namesPageDocs =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md";
const avoidWordDocs = `${namesPageDocs}#avoid-word`;

test("CG.c an Avoid word from a context glossary is refused under its folder, in a file name, in --staged mode and on the public surface, and passes outside it", async () => {
  const root = splitRepository(
    {
      [stateGlossaryPath]: stateGlossary,
      "src/state/public.ts": "export function reclaimState() {}\n",
    },
    [stateRow],
    ["src/state/public.ts"],
  );
  expect(await check(root, ["src/state/reclaim-notes.md"])).toEqual({
    stderr: `src/state/reclaim-notes.md uses "reclaim", which ${stateGlossaryPath} lists under Avoid for "supersedeUnresolved". Repair: Look in the glossary first; rename it with "supersedeUnresolved". (${avoidWordDocs})\n`,
    code: 1,
  });
  expect(await check(root, ["docs/reclaim-notes.md"])).toEqual({
    stderr: "",
    code: 0,
  });
  expect(await check(root, ["src/state/public.ts"])).toEqual({
    stderr: `src/state/public.ts:1 public declaration "reclaimState" breaks Avoid: uses "reclaim", which ${stateGlossaryPath} lists under Avoid for "supersedeUnresolved". Repair: Look in the glossary first; rename it with "supersedeUnresolved".\n`,
    code: 1,
  });
  put(root, "src/state/force-notes.md", "notes\n");
  put(
    root,
    stateGlossaryPath,
    stateGlossary.replace("_Avoid_: reclaim", "_Avoid_: force"),
  );
  git(root, "add", "--", stateGlossaryPath, "src/state/force-notes.md");
  put(root, stateGlossaryPath, stateGlossary);
  expect(await check(root, ["--staged"])).toEqual({
    stderr: `src/state/force-notes.md uses "force", which ${stateGlossaryPath} lists under Avoid for "supersedeUnresolved". Repair: Look in the glossary first; rename it with "supersedeUnresolved". (${avoidWordDocs})\n`,
    code: 1,
  });
});

test("CG.c the root glossary's Avoid words apply under every folder, beside the nearest context glossary's", async () => {
  const root = splitRepository({ [stateGlossaryPath]: stateGlossary }, [
    stateRow,
  ]);
  const refused = await check(root, ["src/state/mutant.md"]);
  expect(refused.code, refused.stderr).toBe(1);
  expect(refused.stderr).toContain(
    'which GLOSSARY.md lists under Avoid for "Planted fault"',
  );
  const mutant = await check(root, ["docs/mutant.md"]);
  expect(mutant.code, mutant.stderr).toBe(1);
});

test("CG.d a heading defined in two glossaries is refused, while two entries with the same name in one glossary pass", async () => {
  const doubled = "# State glossary\n\n**Planted fault**:\nDefined twice.\n";
  const duplicateRoot = splitRepository({ [stateGlossaryPath]: doubled }, [
    stateRow,
  ]);
  const expected = `"Planted fault" is defined in both GLOSSARY.md and ${stateGlossaryPath}. Repair: keep its definition in the one glossary that owns it, and leave a pointer (a scope sentence and a link to the owner) in the other.`;
  expect(mapProblems(mapIn(duplicateRoot), duplicateRoot)).toEqual([expected]);
  expect(await check(duplicateRoot, ["docs/notes.md"])).toEqual({
    stderr: `${expected} (${namesPageDocs})\n`,
    code: 2,
  });

  const twice =
    "# State glossary\n\n**State add-on**:\nFirst entry.\n\n**State add-on**:\nSecond entry.\n";
  const sameGlossary = splitRepository({ [stateGlossaryPath]: twice }, [
    stateRow,
  ]);
  expect(mapProblems(mapIn(sameGlossary), sameGlossary)).toEqual([]);
  expect(await check(sameGlossary, ["docs/notes.md"])).toEqual({
    stderr: "",
    code: 0,
  });
});

test("CG.d a pointer to the owner passes as the second entry for a heading, and a link to nothing the owner holds does not", async () => {
  const pointer =
    "# State glossary\n\n**Planted fault**:\nIn the state context it means a state journal break. See [Planted fault](../../GLOSSARY.md#shared-tool-words).\n";
  const root = splitRepository({ [stateGlossaryPath]: pointer }, [stateRow]);
  expect(mapProblems(mapIn(root), root)).toEqual([]);
  expect(await check(root, ["docs/notes.md"])).toEqual({
    stderr: "",
    code: 0,
  });
  const elsewhere = splitRepository(
    {
      [stateGlossaryPath]: pointer.replace(
        "../../GLOSSARY.md",
        "../../README.md",
      ),
    },
    [stateRow],
  );
  expect(mapProblems(mapIn(elsewhere), elsewhere)).toEqual([
    `"Planted fault" is defined in both GLOSSARY.md and ${stateGlossaryPath}. Repair: keep its definition in the one glossary that owns it, and leave a pointer (a scope sentence and a link to the owner) in the other.`,
  ]);
});

test("CG.e a map link to a missing context glossary is refused in mapProblems, the working-tree check and --staged mode", async () => {
  const missingPath = "src/missing/GLOSSARY.md";
  const root = splitRepository({}, [
    `| Missing | Missing words | [${missingPath}](${missingPath}) |`,
  ]);
  const expected = `GLOSSARY-MAP.md points to ${missingPath}, which does not exist. Repair: correct the link, or remove its row.`;
  expect(mapProblems(mapIn(root), root)).toEqual([expected]);
  expect(await check(root, ["docs/notes.md"])).toEqual({
    stderr: `${expected} (${namesPageDocs})\n`,
    code: 2,
  });
  expect(await check(root, ["--staged"])).toEqual({
    stderr: `git has no staged ${missingPath}, so the names check cannot judge a commit by the ${missingPath} it will contain. Repair: stage it with git add ${missingPath}, then run the names check again. (${namesPageDocs})\n`,
    code: 2,
  });
});

test.each([
  ["leading ./", `./${stateGlossaryPath}`],
  [". segment", "src/./state/GLOSSARY.md"],
  [".. segment", "src/state/../state/GLOSSARY.md"],
  ["doubled slash", "src//state/GLOSSARY.md"],
  ["leading /", `/${stateGlossaryPath}`],
  ["trailing /", `${stateGlossaryPath}/`],
])(
  "CG.g a non-plain mapped glossary path (%s) is refused by mapProblems and every mapped reader",
  async (_kind, badPath) => {
    const root = splitRepository({ [stateGlossaryPath]: stateGlossary }, [
      `| State add-on | State words | [${badPath}](${badPath}) |`,
    ]);
    const expected = `GLOSSARY-MAP.md points to ${badPath}, which is not a plain repository-relative path. Repair: write the link with no leading / or ./, no trailing /, and no . or .. or empty segment.`;
    expect(mapProblems(mapIn(root), root)).toEqual([expected]);
    expect(thrownBy(() => glossaryFilesOf(mapIn(root)))).toBe(expected);
    expect(thrownBy(() => readRepositoryGlossary(root))).toBe(expected);
    expect(thrownBy(() => trackedTexts(root))).toBe(expected);
    expect(await check(root, ["docs/notes.md"])).toEqual({
      stderr: `${expected} (${namesPageDocs})\n`,
      code: 2,
    });
    expect(await check(root, ["--staged"])).toEqual({
      stderr: `${expected} (${namesPageDocs})\n`,
      code: 2,
    });
  },
);

test("CG.h a tracked GLOSSARY.md that GLOSSARY-MAP.md does not link is refused, and one under generated-repository/ is not", async () => {
  const root = splitRepository({
    [stateGlossaryPath]: stateGlossary,
    "generated-repository/settings/GLOSSARY.md":
      "# Starter\n\n**Starter term**:\nA word.\n",
  });
  const expected = `${stateGlossaryPath} is a glossary that GLOSSARY-MAP.md does not link. Repair: add a row to GLOSSARY-MAP.md that links ${stateGlossaryPath} and names the folder it governs.`;
  expect(mapProblems(mapIn(root), root, trackedFiles(root))).toEqual([
    expected,
  ]);
  expect(await check(root, ["docs/notes.md"])).toEqual({
    stderr: `${expected} (${namesPageDocs})\n`,
    code: 2,
  });
  expect(await check(root, ["--staged"])).toEqual({
    stderr: `${expected} (${namesPageDocs})\n`,
    code: 2,
  });
  put(
    root,
    "GLOSSARY-MAP.md",
    mapOf(["| Template | Root words | [GLOSSARY.md](GLOSSARY.md) |", stateRow]),
  );
  git(root, "add", "--", "GLOSSARY-MAP.md");
  expect(await check(root, ["docs/notes.md"])).toEqual({
    stderr: "",
    code: 0,
  });
});

test("CG.i a glossary path written as code in a map row is refused, and the same path in a link passes", async () => {
  const codeRow = `| State add-on | State words | \`${stateGlossaryPath}\` |`;
  const root = splitRepository({ [stateGlossaryPath]: stateGlossary }, [
    codeRow,
    stateRow.replace("State add-on", "State linked"),
  ]);
  const expected = `GLOSSARY-MAP.md writes ${stateGlossaryPath} as code, so no check reads it as a glossary. Repair: make it a Markdown link.`;
  expect(mapProblems(mapIn(root), root)).toContain(expected);
  expect(await check(root, ["docs/notes.md"])).toEqual({
    stderr: `${expected} (${namesPageDocs})\n`,
    code: 2,
  });
  const linkedCode = `| State add-on | State words | [\`${stateGlossaryPath}\`](${stateGlossaryPath}) |`;
  const fixed = splitRepository({ [stateGlossaryPath]: stateGlossary }, [
    linkedCode,
  ]);
  expect(mapProblems(mapIn(fixed), fixed)).toEqual([]);
});

test("CG.j a term bolded in a map row with no heading is refused, and a row with no repository path or a URL passes", async () => {
  const bolded = `| State add-on | **State add-on** and **Missing word** | [${stateGlossaryPath}](${stateGlossaryPath}) |`;
  const root = splitRepository({ [stateGlossaryPath]: stateGlossary }, [
    bolded,
  ]);
  const expected = `GLOSSARY-MAP.md bolds "Missing word" in the row of "State add-on", and no glossary defines it. Repair: add its entry, or unbold it.`;
  expect(mapProblems(mapIn(root), root)).toEqual([expected]);
  expect(await check(root, ["docs/notes.md"])).toEqual({
    stderr: `${expected} (${namesPageDocs})\n`,
    code: 2,
  });
  const outside = splitRepository({ [stateGlossaryPath]: stateGlossary }, [
    stateRow,
    "| Design words | **Module** and **Seam** | The codebase-design skill, under Glossary in its SKILL.md |",
    "| Kernel | **Pin** | [Kernel map](https://example.test/GLOSSARY-MAP.md) |",
  ]);
  expect(mapProblems(mapIn(outside), outside, trackedFiles(outside))).toEqual(
    [],
  );
  expect(await check(outside, ["docs/notes.md"])).toEqual({
    stderr: "",
    code: 0,
  });
});

test("CG.k a Workspace package's src folder that the public surface does not cover is refused, and one it covers passes", async () => {
  const sources = {
    "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
    "packages/demo/package.json": '{"name":"@fixture/demo"}\n',
    "packages/demo/src/index.ts": "export const demo = 1;\n",
  };
  const uncovered = splitRepository(sources);
  expect(await check(uncovered, ["docs/notes.md"])).toEqual({
    stderr: `packages/demo/src is a Workspace package's source that the public surface does not cover, so the symbol gate judges none of its names. Repair: add it to the public surface, for example "packages/demo/src/**/*.ts" under "exports" in ${publicSurfaceFile}.\n`,
    code: 1,
  });
  const stagedRun = await check(uncovered, ["--staged"]);
  expect(stagedRun.code, stagedRun.stderr).toBe(1);
  const covered = splitRepository(sources, [], ["packages/*/src/**/*.ts"]);
  expect(await check(covered, ["docs/notes.md"])).toEqual({
    stderr: "",
    code: 0,
  });
});

test("CG.l a staged glossary or package source that is staged and then deleted from the working tree is still judged by --staged", async () => {
  const unlinked = splitRepository({});
  put(
    unlinked,
    "tests/GLOSSARY.md",
    "# Tests glossary\n\n**Test word**:\nA word.\n",
  );
  git(unlinked, "add", "--", "tests/GLOSSARY.md");
  rmSync(join(unlinked, "tests/GLOSSARY.md"));
  expect(await check(unlinked, ["--staged"])).toEqual({
    stderr: `tests/GLOSSARY.md is a glossary that GLOSSARY-MAP.md does not link. Repair: add a row to GLOSSARY-MAP.md that links tests/GLOSSARY.md and names the folder it governs. (${namesPageDocs})\n`,
    code: 2,
  });
  const uncovered = splitRepository({
    "package.json": JSON.stringify({ workspaces: ["packages/*"] }),
    "packages/demo/package.json": '{"name":"@fixture/demo"}\n',
  });
  put(uncovered, "packages/demo/src/index.ts", "export const demo = 1;\n");
  git(uncovered, "add", "--", "packages/demo/src/index.ts");
  rmSync(join(uncovered, "packages/demo/src/index.ts"));
  const deleted = await check(uncovered, ["--staged"]);
  expect(deleted.code, deleted.stderr).toBe(1);
});

test("CG.m a link written from a nested glossary resolves from that glossary's own folder, so a link to itself is no pointer to the root", () => {
  const entry = (link: string) =>
    `# State glossary\n\n**Planted fault**:\nIn the state context it means a state journal break. See [Planted fault](${link}#shared-tool-words).\n`;
  const itself = splitRepository(
    { [stateGlossaryPath]: entry("GLOSSARY.md") },
    [stateRow],
  );
  expect(mapProblems(mapIn(itself), itself)).toEqual([
    `"Planted fault" is defined in both GLOSSARY.md and ${stateGlossaryPath}. Repair: keep its definition in the one glossary that owns it, and leave a pointer (a scope sentence and a link to the owner) in the other.`,
  ]);
  const owner = splitRepository(
    { [stateGlossaryPath]: entry("../../GLOSSARY.md") },
    [stateRow],
  );
  expect(mapProblems(mapIn(owner), owner)).toEqual([]);
});
