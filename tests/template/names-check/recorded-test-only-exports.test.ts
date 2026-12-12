import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordedAdditionProblems } from "../../../scripts/glossary-additions.ts";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { git } from "../../support/git-fixture.ts";
import { namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();
const list = "recorded-hits/fallow-test-only-exports.json";
const sourceAtBase = `export function existingHook(): number {
  return 1;
}
export type ExistingShape = { readonly size: number };
const listedLater = 2;
export { listedLater };
const hooks = { pairedHook: 3, sourceHook: 4 };
export const { pairedHook, sourceHook: renamedHook } = hooks;
export const [firstHook] = [5];
`;

function upgradedRepository(): string {
  const root = emptyRepository();
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
  put(root, list, JSON.stringify({ about: "a", hits: [] }));
  put(root, "src/hooks.ts", sourceAtBase);
  put(root, "packages/demo/src/shapes.ts", sourceAtBase);
  git(
    root,
    "add",
    "--",
    recordedHitsFile,
    recordedUnusedTermsFile,
    list,
    "src/hooks.ts",
    "packages/demo/src/shapes.ts",
  );
  git(root, "commit", "--quiet", "-m", "before the Template upgrade");
  return root;
}

function namesCheckAgainstBase(root: string, hits: readonly object[]) {
  put(root, list, JSON.stringify({ about: "a", hits }));
  return recordedAdditionProblems(root, "HEAD", (path) =>
    existsSync(join(root, path))
      ? readFileSync(join(root, path), "utf8")
      : undefined,
  );
}

test("the names check admits test-only exports a Template upgrade records when their file already exported them at base, destructured exports included, and refuses one this change adds", () => {
  const root = upgradedRepository();
  put(
    root,
    "src/hooks.ts",
    `${sourceAtBase}export function addedHook(): number {\n  return 2;\n}\n`,
  );
  const existing = [
    { path: "src/hooks.ts", export: "existingHook" },
    { path: "src/hooks.ts", export: "ExistingShape" },
    { path: "src/hooks.ts", export: "listedLater" },
    { path: "src/hooks.ts", export: "pairedHook" },
    { path: "src/hooks.ts", export: "renamedHook" },
    { path: "src/hooks.ts", export: "firstHook" },
    { path: "packages/demo/src/shapes.ts", export: "existingHook" },
  ];
  expect(namesCheckAgainstBase(root, existing)).toEqual([]);
  expect(
    namesCheckAgainstBase(root, [
      ...existing,
      { path: "src/hooks.ts", export: "addedHook" },
      { path: "src/missing.ts", export: "existingHook" },
      { path: "src/hooks.ts", export: "sourceHook" },
    ]),
  ).toEqual(
    [
      "src/hooks.ts export addedHook",
      "src/missing.ts export existingHook",
      "src/hooks.ts export sourceHook",
    ].map(
      (entry) =>
        `${list} adds a recorded test-only export for ${entry}, which HEAD does not record, so this change widens what Fallow's production pass admits. Repair: remove it (use it in production code, move it into its test, or delete it); or, if it must stay, make a reviewed change that gives the entry an "approved" field naming the ticket or pull request that agreed it, with its reason.`,
    ),
  );
});
