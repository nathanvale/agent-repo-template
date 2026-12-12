import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordedAdditionProblems } from "../../../scripts/glossary-additions.ts";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { publicSurfaceFile } from "../../../scripts/surface-match.ts";
import { git } from "../../support/git-fixture.ts";
import { check, namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();
const health = (identities: object, extra: object = {}) => ({
  kind: "health",
  finding_counts: {},
  identity_finding_counts: identities,
  runtime_coverage_findings: [],
  target_keys: [],
  ...extra,
});
const codeWeight = {
  "src/cli-error.ts\u0000codeWeight": { complexity_critical: { count: 1 } },
};

test("a list that moved into recorded-hits is compared with the list at its old path", () => {
  const moves: [string, string, unknown, unknown][] = [
    [
      "recorded-hits/file-size.json",
      "scripts/file-size-recorded-hits.json",
      { "docs/a.md": { lifetime: "standing", reason: "r" } },
      { "docs/b.md": { lifetime: "standing", reason: "r" } },
    ],
    [
      "recorded-hits/fallow-health.json",
      "fallow-health-recorded-hits.json",
      health({}),
      health(codeWeight),
    ],
  ];
  for (const [file, former, landed, grown] of moves) {
    const root = emptyRepository();
    put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
    put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
    put(root, former, JSON.stringify(landed));
    git(root, "add", "--", recordedHitsFile, recordedUnusedTermsFile, former);
    git(root, "commit", "--quiet", "-m", "landed");
    git(root, "rm", "--quiet", former);
    put(root, file, JSON.stringify(landed));
    const read = (path: string) =>
      existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : undefined;
    expect(recordedAdditionProblems(root, "HEAD", read)).toEqual([]);
    put(root, file, JSON.stringify(grown));
    expect(recordedAdditionProblems(root, "HEAD", read)).toHaveLength(1);
  }
});

test("the health list accepts the file_lines_categories key that Fallow 3.52.0 saves", () => {
  const root = emptyRepository();
  const file = "recorded-hits/fallow-health.json";
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
  put(root, file, JSON.stringify(health({})));
  git(root, "add", "--", recordedHitsFile, recordedUnusedTermsFile, file);
  git(root, "commit", "--quiet", "-m", "landed");
  put(root, file, JSON.stringify(health({}, { file_lines_categories: true })));
  expect(
    recordedAdditionProblems(root, "HEAD", (path) =>
      existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : undefined,
    ),
  ).toEqual([]);
});

test("every Names check reader uses the new paths outside tests/template/ and fails on old-only fixtures", async () => {
  const expectedNewPaths = {
    hits: "recorded-hits/names-check.json",
    unusedTerms: "recorded-hits/unused-terms.json",
    publicSurface: "public-surface.json",
  } as const;

  expect(recordedHitsFile).toBe(expectedNewPaths.hits);
  expect(recordedUnusedTermsFile).toBe(expectedNewPaths.unusedTerms);
  expect(publicSurfaceFile).toBe(expectedNewPaths.publicSurface);

  function setupNamesFixture(
    files: Readonly<Record<string, string>>,
    message: string,
  ): string {
    const repo = emptyRepository();
    const baseFiles: Record<string, string> = {
      "GLOSSARY.md": "# Glossary\n\n**Category**:\nA domain category.\n",
      "GLOSSARY-MAP.md": "# Glossary map\n\n[G](GLOSSARY.md)\n",
      "names-plain-words.json": '{"words":[]}\n',
      ...files,
    };
    for (const [path, text] of Object.entries(baseFiles)) {
      put(repo, path, text);
    }
    git(repo, "add", "--", ...Object.keys(baseFiles));
    git(repo, "commit", "--quiet", "-m", message);
    return repo;
  }

  const fresh = setupNamesFixture(
    {
      [expectedNewPaths.publicSurface]:
        '{"exports":[],"consumedExports":[],"importers":[]}\n',
      [expectedNewPaths.hits]: '{"hits":[]}\n',
      [expectedNewPaths.unusedTerms]: '{"terms":[]}\n',
      "docs/category.md": "Category.\n",
    },
    "new paths only",
  );
  expect(await check(fresh, ["--against", "HEAD"])).toEqual({
    code: 0,
    stderr: "",
  });
  expect(existsSync(join(fresh, "tests/template"))).toBe(false);

  const legacyOnly = setupNamesFixture(
    {
      "tests/template/names-check/public-surface.json":
        '{"exports":[],"consumedExports":[],"importers":[]}\n',
      "tests/template/names-check/recorded-hits.json": '{"hits":[]}\n',
      "tests/template/names-check/recorded-unused-terms.json": '{"terms":[]}\n',
    },
    "old paths only",
  );
  const refused = await check(legacyOnly, ["--against", "HEAD"]);
  expect(refused.code, refused.stderr).toBe(2);
  expect(refused.stderr).toContain(expectedNewPaths.publicSurface);

  put(
    legacyOnly,
    expectedNewPaths.publicSurface,
    '{"exports":[],"consumedExports":[],"importers":[]}\n',
  );
  git(legacyOnly, "add", "--", expectedNewPaths.publicSurface);
  git(legacyOnly, "commit", "--quiet", "-m", "add new public surface only");
  const refusedLists = await check(legacyOnly, ["--against", "HEAD"]);
  expect(refusedLists.code, refusedLists.stderr).toBe(2);
  expect(refusedLists.stderr).toContain(expectedNewPaths.hits);

  put(legacyOnly, expectedNewPaths.hits, '{"hits":[]}\n');
  git(
    legacyOnly,
    "rm",
    "--quiet",
    "--",
    "tests/template/names-check/recorded-unused-terms.json",
  );
  git(legacyOnly, "add", "--", expectedNewPaths.hits);
  git(legacyOnly, "commit", "--quiet", "-m", "add new hits list only");
  const refusedUnused = await check(legacyOnly, ["--against", "HEAD"]);
  expect(refusedUnused.code, refusedUnused.stderr).toBe(2);
  expect(refusedUnused.stderr).toContain(expectedNewPaths.unusedTerms);
});

test("recorded-hits/names-check.json and recorded-hits/unused-terms.json compare against their old tests/template/names-check/ paths at base across the move", () => {
  const cases: readonly [string, string, unknown, unknown][] = [
    [
      "recorded-hits/names-check.json",
      "tests/template/names-check/recorded-hits.json",
      { hits: [{ path: "docs/a.md", word: "kind", reason: "r" }] },
      {
        hits: [
          { path: "docs/a.md", word: "kind", reason: "r" },
          { path: "docs/b.md", word: "kind", reason: "r" },
        ],
      },
    ],
    [
      "recorded-hits/unused-terms.json",
      "tests/template/names-check/recorded-unused-terms.json",
      { terms: [{ term: "Category", reason: "r", ticket: "MAG-1" }] },
      {
        terms: [
          { term: "Category", reason: "r", ticket: "MAG-1" },
          { term: "Other", reason: "r", ticket: "MAG-2" },
        ],
      },
    ],
  ];
  for (const [newPath, oldPath, landed, grown] of cases) {
    const root = emptyRepository();
    put(root, "tests/template/names-check/recorded-hits.json", '{"hits":[]}');
    put(
      root,
      "tests/template/names-check/recorded-unused-terms.json",
      '{"terms":[]}',
    );
    put(root, oldPath, JSON.stringify(landed));
    git(
      root,
      "add",
      "--",
      "tests/template/names-check/recorded-hits.json",
      "tests/template/names-check/recorded-unused-terms.json",
    );
    git(root, "commit", "--quiet", "-m", "landed at old path");
    git(root, "rm", "--quiet", "--", oldPath);
    put(root, newPath, JSON.stringify(landed));
    const read = (path: string) =>
      existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : undefined;
    expect(recordedAdditionProblems(root, "HEAD", read)).toEqual([]);
    put(root, newPath, JSON.stringify(grown));
    expect(recordedAdditionProblems(root, "HEAD", read)).toHaveLength(1);
    put(
      root,
      "public-surface.json",
      JSON.stringify({
        exports: [],
        consumedExports: [],
        importers: [],
        recordedLists: [
          "tests/template/names-check/recorded-hits.json",
          "tests/template/names-check/recorded-unused-terms.json",
        ],
      }),
    );
    expect(recordedAdditionProblems(root, "HEAD", read)).toHaveLength(1);
  }
});
