import { afterAll } from "bun:test";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  RepositoryTarget,
  SettingsSeam,
} from "../../src/repository-settings/github-seam.ts";
import type { SettingsRefusal } from "../../src/repository-settings/settings-apply.ts";
import type { SettingsPlan } from "../../src/repository-settings/settings-drift.ts";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import { REPOSITORY_SETTINGS_FILES } from "./recipe-copies.ts";
import { testFolder } from "./test-folder.ts";

export type ShippedApplyOutcome =
  | {
      readonly ok: true;
      readonly applied: number;
      readonly plan: SettingsPlan;
      readonly slug: RepositoryTarget;
    }
  | SettingsRefusal;

type ShippedApply = (
  root: string,
  seam: SettingsSeam,
  slug: RepositoryTarget,
  applyCommand?: string,
  options?: {
    readonly allowRemoveUnmanagedRules?: boolean;
    readonly allowRemoveUnmanagedLabels?: boolean;
  },
) => Promise<ShippedApplyOutcome>;

const copies: string[] = [];
afterAll(() => {
  for (const copy of copies.splice(0)) rmSync(copy, { recursive: true });
});

function shippedScriptsCopy(): string {
  const copy = testFolder("shipped-repo-settings-");
  copies.push(copy);
  const scripts = join(copy, "scripts");
  mkdirSync(join(scripts, "repository-settings"), { recursive: true });
  cpSync(
    join(ROOT, "generated-repository/scripts/repo-settings.ts"),
    join(scripts, "repo-settings.ts"),
  );
  cpSync(
    join(ROOT, "generated-repository/scripts/refusal-entry.ts"),
    join(scripts, "refusal-entry.ts"),
  );
  for (const file of REPOSITORY_SETTINGS_FILES)
    cpSync(
      join(ROOT, "src/repository-settings", file),
      join(scripts, "repository-settings", file),
    );
  return scripts;
}

let shipped: Promise<ShippedApply> | undefined;

async function loadShippedApply(): Promise<ShippedApply> {
  const loaded: unknown = await import(
    pathToFileURL(join(shippedScriptsCopy(), "repo-settings.ts")).href
  );
  const apply: unknown = Reflect.get(Object(loaded), "applyRepositorySettings");
  if (typeof apply !== "function")
    throw new Error(
      "generated-repository/scripts/repo-settings.ts exports no applyRepositorySettings. Repair: export it from the shipped script, then run this test again.",
    );
  // SAFETY: the shipped script declares applyRepositorySettings with this signature; the check above proves it is a function.
  return apply as ShippedApply;
}

export async function applyRepositorySettings(
  root: string,
  seam: SettingsSeam,
  slug: RepositoryTarget,
  applyCommand?: string,
  options?: {
    readonly allowRemoveUnmanagedRules?: boolean;
    readonly allowRemoveUnmanagedLabels?: boolean;
  },
): Promise<ShippedApplyOutcome> {
  shipped ??= loadShippedApply();
  return (await shipped)(root, seam, slug, applyCommand, options);
}
