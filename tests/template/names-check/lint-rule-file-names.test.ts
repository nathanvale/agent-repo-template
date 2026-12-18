import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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

const requiredPaths = [
  "src/gizmo/branch-changes.ts",
  "src/gizmo/refusal-entry.ts",
  "src/gizmo/strict-text.ts",
  "src/shared/gizmo.ts",
  "tests/support/test-folder.ts",
];

function ruleSources(): string[] {
  return readdirSync(join(ROOT, "config"))
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => `config/${name}`);
}

const ownerPatterns = [
  /isOwnerFile\([^,]+,\s*"([a-z-]+\.ts)"\)/g,
  /\(\?:\^\|\\\/\)([a-z-]+\\\.ts)\$/g,
  /"\/(?:[a-z-]+\/)*([a-z-]+\.ts)"/g,
];

function ownerNames(text: string): string[] {
  return ownerPatterns.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((found) =>
      String(found[1]).replace("\\.", "."),
    ),
  );
}

test("every owner file name and folder in the rule configs under config/ (isOwnerFile names, (?:^|/)name.ts patterns, owner path strings, src/shared/) has a path in the names check test below", () => {
  const texts = ruleSources().map((source) =>
    readFileSync(join(ROOT, source), "utf8"),
  );
  const named = new Set(texts.flatMap(ownerNames));
  expect({
    sources: texts.length > 5,
    sharedFolder: texts.some((text) => text.includes("src/shared/")),
    unlisted: [...named].filter(
      (name) => !requiredPaths.some((path) => path.endsWith(`/${name}`)),
    ),
  }).toEqual({ sources: true, sharedFolder: true, unlisted: [] });
  expect(named.size).toBe(4);
});

const gizmoGlossary = "# Glossary\n\n**Gizmo**:\nA thing this fixture names.\n";

function baseRepository(
  plainWords: readonly string[],
  glossaryText = gizmoGlossary,
): string {
  const root = emptyRepository();
  const base: Record<string, string> = {
    "GLOSSARY.md": glossaryText,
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

test("a template file name word stays refused outside the required name: with entry on a glossary term's Avoid line, src/gizmo/entry.ts is refused while src/gizmo/refusal-entry.ts passes", async () => {
  const root = baseRepository(["src"], `${gizmoGlossary}_Avoid_: entry\n`);
  commitFiles(root, ["src/gizmo/refusal-entry.ts"], "required name");
  const required = await check(root, ["--against", "HEAD~1"]);
  commitFiles(root, ["src/gizmo/entry.ts"], "avoided word");
  const avoided = await check(root, ["--against", "HEAD~1"]);
  expect({
    required: required.code,
    avoided: avoided.code,
    avoidedPath: avoided.stderr.startsWith('src/gizmo/entry.ts uses "entry"'),
  }).toEqual({ required: 0, avoided: 1, avoidedPath: true });
});

test("a plain word that a glossary term already uses is still refused as a duplicate, even when it is a template file name word", async () => {
  const root = baseRepository(
    ["shared", "src"],
    "# Glossary\n\n**Shared gizmo**:\nA thing this fixture names.\n",
  );
  const checked = await check(root, ["--against", "HEAD"]);
  expect(checked.code, checked.stderr).toBe(2);
  expect(checked.stderr).toContain(
    'lists "shared", which is already a glossary word.',
  );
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
