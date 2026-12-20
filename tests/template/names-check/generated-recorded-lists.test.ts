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
