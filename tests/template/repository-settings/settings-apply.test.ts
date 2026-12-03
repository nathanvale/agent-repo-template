import { expect, test } from "bun:test";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repositorySettingsDriftChecks } from "../../../src/repository-settings/doctor-drift.ts";
import {
  createFixtureSeam,
  type FixtureState,
} from "../../../src/repository-settings/github-seam.ts";
import { applyRepositorySettings } from "../../../src/repository-settings/settings-apply.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const fixturesDir = join(
  ROOT,
  "tests",
  "template",
  "repository-settings",
  "fixtures",
);
const templateSlug = {
  repositoryOwner: "nathanvale",
  name: "agent-repo-template",
};
const throwawaySlug = { repositoryOwner: "nathanvale", name: "throwaway-repo" };

function loadFixture(name: string): FixtureState {
  // SAFETY: recorded test fixture JSON conforms to FixtureState.
  return JSON.parse(
    readFileSync(join(fixturesDir, name), "utf8"),
  ) as FixtureState;
}

test("template apply Repairs name repo-settings apply while a generated repository's Repair names --apply", async () => {
  const seam = createFixtureSeam(loadFixture("apply-refusal.json"));
  const templateRefusal = await applyRepositorySettings(
    ROOT,
    seam,
    throwawaySlug,
  );
  expect(templateRefusal.ok).toBe(false);
  if (templateRefusal.ok) return;
  expect(templateRefusal.repair).toContain("bun run repo-settings apply");
  expect(templateRefusal.repair).not.toContain("--apply");

  const tempRepo = folder("generated-repo-settings-repair-");
  const scriptsDir = join(tempRepo, "scripts");
  const libDir = join(scriptsDir, "repository-settings");
  mkdirSync(libDir, { recursive: true });
  cpSync(
    join(ROOT, "generated-repository", "scripts", "repo-settings.ts"),
    join(scriptsDir, "repo-settings.ts"),
  );
  for (const file of [
    "github-seam.ts",
    "settings-definition.ts",
    "settings-drift.ts",
    "settings-read.ts",
    "settings-apply.ts",
  ]) {
    cpSync(join(ROOT, "src", "repository-settings", file), join(libDir, file));
  }
  const scriptPath = join(scriptsDir, "repo-settings.ts");
  const generatedRefusal = Bun.spawnSync(
    [
      process.execPath,
      scriptPath,
      "--apply",
      "--root",
      ROOT,
      "--repo",
      "nathanvale/throwaway-repo",
      "--fixtures",
      join(fixturesDir, "apply-refusal.json"),
    ],
    { cwd: tempRepo, stdout: "pipe", stderr: "pipe" },
  );
  expect(generatedRefusal.exitCode).toBe(3);
  expect(generatedRefusal.stderr.toString()).toContain(
    "Repair: sign in as an account with admin on nathanvale/throwaway-repo, then rerun bun run repo-settings --apply.",
  );

  const driftedState = loadFixture("template-settings.json");
  driftedState.repository["allow_squash_merge"] = true;
  const generatedWarnings = await repositorySettingsDriftChecks(ROOT, {
    seam: createFixtureSeam(driftedState),
    slug: templateSlug,
    applyCommand: "bun run repo-settings --apply",
  });
  expect(generatedWarnings[0]?.detail).toContain(
    "Repair: run bun run repo-settings --apply.",
  );
});
