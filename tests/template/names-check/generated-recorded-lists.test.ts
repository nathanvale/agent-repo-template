import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  recordedAdditionProblems,
  recordedListFiles,
} from "../../../scripts/glossary-additions.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { git } from "../../support/git-fixture.ts";
import { namesCheckFixture, put } from "./names-check-fixture.ts";
import { plants } from "./recorded-list-fixtures.ts";

const { emptyRepository } = namesCheckFixture();
const generatedSettings = join(
  import.meta.dir,
  "../../../generated-repository/settings",
);
const guardedByHostedGrowthStep = "recorded-hits/fallow-health.json";
const generatedShippedLists = readdirSync(
  join(generatedSettings, "recorded-hits"),
)
  .map((name) => `recorded-hits/${name}`)
  .filter(
    (file) =>
      recordedListFiles.includes(file) && file !== guardedByHostedGrowthStep,
  );

test.each(generatedShippedLists)(
  "the generated repository's recordedLists still refuses a rise in %s",
  (file) => {
    const plant = plants.get(file);
    if (plant === undefined) throw new Error(`${file} has no planted addition`);
    const root = emptyRepository();
    put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
    put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
    put(root, file, JSON.stringify(plant.landed));
    put(
      root,
      publicSurfaceFile,
      readFileSync(join(generatedSettings, publicSurfaceFile), "utf8"),
    );
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "-m", "landed with generated lists");
    for (const grown of plant.grown) {
      put(root, file, JSON.stringify(grown));
      const refused = recordedAdditionProblems(root, "HEAD", (path) =>
        existsSync(join(root, path))
          ? readFileSync(join(root, path), "utf8")
          : undefined,
      );
      expect(refused).toHaveLength(1);
      expect(refused[0]).toStartWith(`${file} `);
      expect(refused[0]).toContain("so this change widens what");
    }
  },
);

const inProcessList = "recorded-hits/in-process-functions.json";
const ownedNew = "scripts/owned-new.ts";
const ownedAtBase = "scripts/owned-at-base.ts";
const ownNew = "src/own-new.ts";
type InProcessEntry =
  | {
      readonly unhit: number;
      readonly reason: string;
      readonly approved?: string;
    }
  | {
      readonly absent: true;
      readonly reason: string;
      readonly approved?: string;
    };

function generatedSurface(): object {
  const parsed: unknown = JSON.parse(
    readFileSync(join(generatedSettings, publicSurfaceFile), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null)
    throw new Error(
      `${publicSurfaceFile} in generated settings is not an object`,
    );
  return parsed;
}

function upgradeRepository(atBase: Record<string, InProcessEntry>) {
  const root = emptyRepository();
  const surface = generatedSurface();
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
  put(root, ".template.json", "{}\n");
  put(root, ownedAtBase, "export const a = 1;\n");
  put(root, inProcessList, JSON.stringify({ files: atBase }));
  put(root, publicSurfaceFile, JSON.stringify(surface));
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "-m", "base");
  put(
    root,
    publicSurfaceFile,
    JSON.stringify({
      ...surface,
      templateOwnedPaths: { [ownedNew]: "1", [ownedAtBase]: "1" },
    }),
  );
  return (files: Record<string, InProcessEntry>): string[] => {
    put(root, inProcessList, JSON.stringify({ files }));
    return recordedAdditionProblems(root, "HEAD", (path) =>
      existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : undefined,
    );
  };
}

test("an upgrade-recorded absent entry for a template-owned file new since base is admitted without approval", () => {
  const problemsAfter = upgradeRepository({});
  expect(problemsAfter({ [ownedNew]: { absent: true, reason: "r" } })).toEqual(
    [],
  );
});

test.each([
  [
    "the repository's own new file",
    { [ownNew]: { absent: true, reason: "r" } },
    ownNew,
  ],
  [
    "a template-owned file that base already has",
    { [ownedAtBase]: { absent: true, reason: "r" } },
    ownedAtBase,
  ],
  [
    "an unhit count rather than an absent entry",
    { [ownedNew]: { unhit: 1, reason: "r" } },
    ownedNew,
  ],
] as const)(
  "a new in-process entry without approval is refused for %s",
  (_case, files, path) => {
    const refused = upgradeRepository({})(files);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toStartWith(`${inProcessList} adds `);
    expect(refused[0]).toContain(path);
  },
);

test("a template-owned entry base already records cannot rise to absent without approval", () => {
  const problemsAfter = upgradeRepository({
    [ownedNew]: { unhit: 1, reason: "r" },
  });
  const refused = problemsAfter({ [ownedNew]: { absent: true, reason: "r" } });
  expect(refused).toHaveLength(1);
  expect(refused[0]).toStartWith(`${inProcessList} raises `);
});

test("a first in-process recording with approved passes", () => {
  const problemsAfter = upgradeRepository({});
  expect(
    problemsAfter({
      [ownNew]: { unhit: 2, reason: "r", approved: "#48" },
      [ownedAtBase]: { absent: true, reason: "r", approved: "#48" },
    }),
  ).toEqual([]);
});

test("the generated recordedLists selects every recorded list generated settings ship, except the health list the hosted growth step guards", () => {
  const shipped = [
    ...readdirSync(generatedSettings),
    ...generatedShippedLists,
  ].filter(
    (file) =>
      recordedListFiles.includes(file) && file !== guardedByHostedGrowthStep,
  );
  const selected: unknown = Reflect.get(generatedSurface(), "recordedLists");
  expect(shipped).toContain(publicSurfaceFile);
  expect(shipped).toContain("names-plain-words.json");
  expect(
    Array.isArray(selected) ? selected.map(String).sort() : selected,
  ).toEqual([...new Set(shipped)].sort());
});
