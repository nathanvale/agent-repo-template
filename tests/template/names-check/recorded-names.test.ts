import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordedAdditionProblems } from "../../../scripts/glossary-additions.ts";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import { namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();

const surface = JSON.stringify({
  exports: ["src/**/*.ts"],
  consumedExports: [],
  importers: [],
  recordedLists: [recordedHitsFile],
});

function repositoryWithBase(files: Readonly<Record<string, string>>) {
  const root = emptyRepository();
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
  put(root, publicSurfaceFile, surface);
  const paths = [recordedHitsFile, recordedUnusedTermsFile, publicSurfaceFile];
  for (const [path, content] of Object.entries(files)) {
    put(root, path, content);
    paths.push(path);
  }
  git(root, "add", "--", ...paths);
  git(root, "commit", "--quiet", "-m", "base");
  return {
    root,
    problems: (hits: readonly Record<string, unknown>[]): string[] => {
      put(root, recordedHitsFile, JSON.stringify({ hits }));
      return recordedAdditionProblems(root, "HEAD", (path) =>
        existsSync(join(root, path))
          ? readFileSync(join(root, path), "utf8")
          : undefined,
      );
    },
  };
}

test("admits a new declaration recorded hit without approved when the same declaration existed at base with that word", () => {
  const { problems } = repositoryWithBase({
    "src/thing.ts": "export interface ThingKind { readonly kind: string; }\n",
  });
  expect(
    problems([
      {
        path: "src/thing.ts",
        word: "kind",
        declaration: "ThingKind",
        reason: "in the public surface before the template upgrade to abc1234",
      },
      {
        path: "src/thing.ts",
        word: "kind",
        declaration: "ThingKind.kind",
        reason: "in the public surface before the template upgrade to abc1234",
      },
    ]),
  ).toEqual([]);
});

test("refuses a hand-added recorded hit for a declaration that did not exist at base", () => {
  const { root, problems } = repositoryWithBase({
    "src/thing.ts": "export interface ThingKind { readonly kind: string; }\n",
  });
  put(
    root,
    "src/thing.ts",
    "export interface ThingKind { readonly kind: string; }\nexport type ExtraKind = string;\n",
  );
  const refused = problems([
    {
      path: "src/thing.ts",
      word: "kind",
      declaration: "ExtraKind",
      reason: "hand-added for a new declaration",
    },
  ]);
  expect(refused).toHaveLength(1);
  expect(refused[0]).toContain("ExtraKind");
  expect(refused[0]).toContain("so this change widens what");
});

test("refuses a hand-added recorded hit when the declaration existed at base without that word", () => {
  const { problems } = repositoryWithBase({
    "src/thing.ts": "export interface Thing { readonly label: string; }\n",
  });
  const refused = problems([
    {
      path: "src/thing.ts",
      word: "kind",
      declaration: "Thing",
      reason: "word was not in Thing at base",
    },
  ]);
  expect(refused).toHaveLength(1);
  expect(refused[0]).toContain("Thing");
  expect(refused[0]).toContain("so this change widens what");
});

test("refuses a hand-added file hit without declaration even when the file existed at base", () => {
  const { problems } = repositoryWithBase({
    "src/kind.ts": "export const value = 1;\n",
  });
  const refused = problems([
    {
      path: "src/kind.ts",
      word: "kind",
      reason: "file hit without approval",
    },
  ]);
  expect(refused).toHaveLength(1);
  expect(refused[0]).toContain("src/kind.ts");
  expect(refused[0]).toContain("so this change widens what");
});
