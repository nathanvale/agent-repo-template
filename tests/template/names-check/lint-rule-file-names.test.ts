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

const ruleSources = ["config/entry-rules.mjs", "config/payload-rules.mjs"];

const requiredFileNames = [
  "branch-changes.ts",
  "refusal-entry.ts",
  "strict-text.ts",
];

test("every file name a template lint rule requires is listed here, so the names check test below covers each one", () => {
  const named = new Set<string>();
  for (const source of ruleSources) {
    const text = readFileSync(join(ROOT, source), "utf8");
    for (const found of text.matchAll(/isOwnerFile\([^,]+,\s*"([^"]+)"\)/g))
      named.add(found[1] ?? "");
    for (const found of text.matchAll(/\(\?:\^\|\\\/\)([a-z-]+)\\\.ts\$/g))
      named.add(`${found[1] ?? ""}.ts`);
  }
  named.delete("cli.ts");
  expect([...named].toSorted()).toEqual(requiredFileNames);
});

test("a names check against a base with none of their words accepts a new file under every file name a template lint rule requires, and a new src/shared/ folder, while still refusing an unknown word", async () => {
  const root = emptyRepository();
  const base: Record<string, string> = {
    "GLOSSARY.md": "# Glossary\n\n**Gizmo**:\nA thing this fixture names.\n",
    [recordedHitsFile]: JSON.stringify({ hits: [] }),
    [recordedProseHitsFile]: JSON.stringify({ hits: [] }),
    [recordedUnusedTermsFile]: JSON.stringify({ terms: [] }),
    "names-plain-words.json": JSON.stringify({
      words: ["src"].map((word) => ({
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
  const added = [
    "src/shared/gizmo.ts",
    ...requiredFileNames.map((name) => `src/gizmo/${name}`),
  ];
  for (const path of added) put(root, path, "export const value = 1;\n");
  git(root, "add", "--", ...added);
  git(root, "commit", "--quiet", "-m", "required names");
  const accepted = await check(root, ["--against", "HEAD~1"]);
  put(root, "src/gizmo/wobbly.ts", "export const value = 1;\n");
  git(root, "add", "--", "src/gizmo/wobbly.ts");
  git(root, "commit", "--quiet", "-m", "unknown word");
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
