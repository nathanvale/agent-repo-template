import { describe, expect, test } from "bun:test";
import {
  CHANGESET_FOLDER,
  KERNEL_RECIPE,
  PIN_SETTINGS,
  type Recipe,
} from "../../../src/shared/recipe.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  copiedFiles,
  publicSurfaceCopies,
} from "../../support/recipe-fixture.ts";

const scriptsOf = (files: readonly string[]) =>
  files.filter((file) => file.startsWith("scripts/")).toSorted();

describe("the recipe", () => {
  test("it copies the Changesets config and README into .changeset and the gated-paths script into scripts", async () => {
    const files = await copiedFiles(ROOT, KERNEL_RECIPE);
    expect(
      files
        .filter((file) => file.startsWith(`${CHANGESET_FOLDER}/`))
        .toSorted(),
    ).toEqual([
      `${CHANGESET_FOLDER}/README.md`,
      `${CHANGESET_FOLDER}/config.json`,
    ]);
    expect(scriptsOf(files)).toContain("scripts/check-gated-paths.ts");
    expect(scriptsOf(files)).toEqual(scriptsOf(publicSurfaceCopies(ROOT)));
    expect(
      files.filter((file) => file.startsWith("recorded-hits/")).toSorted(),
    ).toEqual([
      "recorded-hits/eslint-suppressions.json",
      "recorded-hits/fallow-approvals.json",
      "recorded-hits/fallow-dead-code.json",
      "recorded-hits/fallow-duplicates.json",
      "recorded-hits/fallow-health.json",
      "recorded-hits/fallow-test-only-exports.json",
      "recorded-hits/file-size.json",
      "recorded-hits/in-process-functions.json",
      "recorded-hits/names-check.json",
      "recorded-hits/prose-vocabulary.json",
      "recorded-hits/unused-terms.json",
    ]);
  });
});

const folder = ownedFolders();

function surfaceFixture(added: readonly string[]) {
  const root = folder("recipe-copy-surface-");
  const shipped = ["scripts/check.ts", ...added];
  for (const path of [
    "generated-repository/settings/package.json",
    "generated-repository/scripts/gated.ts",
    ...shipped,
  ])
    write(root, path, "export {};\n");
  write(
    root,
    "public-surface.json",
    JSON.stringify({
      exports: ["generated-repository/scripts/**/*.ts", ...shipped],
      consumedExports: [],
      importers: [],
    }),
  );
  const recipe = (only: readonly string[]): Recipe => ({
    pin: PIN_SETTINGS,
    copies: [
      { from: "generated-repository/scripts", into: "scripts" },
      { from: "scripts", into: "scripts", only },
    ],
    checkCommand: "bun run check",
  });
  return { root, recipe, names: shipped.map((path) => path.slice(8)) };
}

describe("the recipe's scripts against a fixture public surface", () => {
  const additions = [0, 1, 2, 3].map((count) =>
    Array.from({ length: count }, (_, index) => `scripts/added-${index}.ts`),
  );

  test.each(additions.map((added) => [added.length, added] as const))(
    "property: with %d shipped scripts added to the surface and the copy, the derived list matches with no test edit",
    async (_count, added) => {
      const { root, recipe, names } = surfaceFixture(added);
      expect(scriptsOf(await copiedFiles(root, recipe(names)))).toEqual(
        scriptsOf(publicSurfaceCopies(root, recipe(names))),
      );
    },
  );

  test.each(
    additions.flat().map((missing) => [missing.slice(8), missing] as const),
  )(
    "property: a copy that misses the shipped %s is caught, naming it",
    async (name, missing) => {
      const { root, recipe, names } = surfaceFixture(additions.at(-1) ?? []);
      const only = names.filter((each) => each !== name);
      const copied = new Set(await copiedFiles(root, recipe(only)));
      expect(
        publicSurfaceCopies(root, recipe(only)).filter(
          (path) => !copied.has(path),
        ),
      ).toEqual([missing]);
    },
  );

  test("refuses a public surface export that no Recipe copy reads, naming it and the repair", () => {
    const { root, recipe } = surfaceFixture([]);
    write(root, "elsewhere/loose.ts", "export {};\n");
    write(
      root,
      "public-surface.json",
      JSON.stringify({
        exports: ["elsewhere/loose.ts"],
        consumedExports: [],
        importers: [],
      }),
    );
    expect(() => publicSurfaceCopies(root, recipe([]))).toThrow(
      `public-surface.json exports elsewhere/loose.ts, which no Recipe copy reads. Repair: add a Recipe copy for its folder in src/shared/recipe.ts, or remove it from exports.`,
    );
  });
});
