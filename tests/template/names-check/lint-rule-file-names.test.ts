import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { recordedProseHitsFile } from "../../../scripts/repository-glossary.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { git } from "../../support/git-fixture.ts";
import { check, namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();

const eslintConfig = "generated-repository/overlay/eslint.config.mjs";

const requiredPaths = [
  "src/gizmo/branch-changes.ts",
  "src/gizmo/refusal-entry.ts",
  "src/gizmo/strict-text.ts",
  "src/shared/gizmo.ts",
  "tests/support/test-folder.ts",
];

function ruleSources(): string[] {
  const text = readFileSync(join(ROOT, eslintConfig), "utf8");
  return [...text.matchAll(/from "\.\/(config\/[a-z-]+\.mjs)"/g)].map(
    (found) => found[1] ?? "",
  );
}

test("every owner file name and folder in the rule configs the generated eslint.config.mjs imports (isOwnerFile names, (?:^|/)name.ts patterns, owner path strings, src/shared/) has a path in the names check test below", () => {
  const sources = ruleSources();
  const named = new Set<string>();
  let sharedFolder = false;
  for (const source of sources) {
    const text = readFileSync(join(ROOT, source), "utf8");
    for (const found of text.matchAll(/isOwnerFile\([^,]+,\s*"([^"]+)"\)/g))
      named.add(found[1] ?? "");
    for (const found of text.matchAll(/\(\?:\^\|\\\/\)([a-z-]+)\\\.ts\$/g))
      named.add(`${found[1] ?? ""}.ts`);
    for (const found of text.matchAll(/"((?:\/[a-z-]+)+\.ts)"/g))
      named.add((found[1] ?? "").slice(1));
    sharedFolder ||= text.includes("src/shared/");
  }
  expect({ sources: sources.length > 5, sharedFolder }).toEqual({
    sources: true,
    sharedFolder: true,
  });
  for (const name of named)
    expect(
      requiredPaths.some((path) => path.endsWith(name)),
      name,
    ).toBe(true);
  expect(named.size).toBe(4);
});

function baseRepository(plainWords: readonly string[]): string {
  const root = emptyRepository();
  const base: Record<string, string> = {
    "GLOSSARY.md": "# Glossary\n\n**Gizmo**:\nA thing this fixture names.\n",
    [recordedHitsFile]: JSON.stringify({ hits: [] }),
    [recordedProseHitsFile]: JSON.stringify({ hits: [] }),
    [recordedUnusedTermsFile]: JSON.stringify({ terms: [] }),
    "names-plain-words.json": JSON.stringify({
      words: plainWords.map((word) => ({
        word,
        reason: "File name word in this fixture.",
      })),
    }),
    [publicSurfaceFile]: JSON.stringify({
      exports: [],
      consumedExports: [],
      importers: [],
    }),
  };
  for (const [path, content] of Object.entries(base)) put(root, path, content);
  git(root, "add", "--", ...Object.keys(base));
  git(root, "commit", "--quiet", "-m", "base");
  return root;
}

function commitFiles(root: string, paths: readonly string[], message: string) {
  for (const path of paths) put(root, path, "export const value = 1;\n");
  git(root, "add", "--", ...paths);
  git(root, "commit", "--quiet", "-m", message);
}

test("a repository that already lists a template file name word such as shared as a plain word still passes the names check", async () => {
  const root = baseRepository(["shared", "src"]);
  commitFiles(root, ["src/shared/gizmo.ts"], "shared folder");
  const checked = await check(root, ["--against", "HEAD~1"]);
  expect({ code: checked.code, stderr: checked.stderr }).toEqual({
    code: 0,
    stderr: "",
  });
});

test("a names check against a base with none of their words accepts a new file under every file name a template lint rule requires, and a new src/shared/ folder, while still refusing an unknown word", async () => {
  const root = baseRepository(["src"]);
  commitFiles(root, requiredPaths, "required names");
  const accepted = await check(root, ["--against", "HEAD~1"]);
  commitFiles(root, ["src/gizmo/wobbly.ts"], "unknown word");
  const refused = await check(root, ["--against", "HEAD~1"]);
  expect({
    accepted: { code: accepted.code, stderr: accepted.stderr },
    refusedCode: refused.code,
    refusedWord: refused.stderr.startsWith(
      'src/gizmo/wobbly.ts uses "wobbly", which no glossary term uses.',
    ),
  }).toEqual({
    accepted: { code: 0, stderr: "" },
    refusedCode: 1,
    refusedWord: true,
  });
});
