import { existsSync, readFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import type { ProcessEnvMap } from "./template-upgrade-git.ts";
import type { PackageDependencyChange } from "./template-upgrade-json-merge.ts";
import {
  plainFileIdentityChange,
  plainFileEntry,
} from "./template-upgrade-plain-file.ts";
import {
  createTemplateUpgradeApplyStep,
  type TemplateUpgradeApplyStep,
} from "./template-upgrade-report.ts";
import {
  runWorktreeStep,
  type TemplateUpgradeBunResult,
} from "./template-upgrade-worktree.ts";

export const JSON_FORMAT_STEP = "biome format --write";

const BIOME_BIN = "node_modules/.bin/biome";
const FORMAT_TIMEOUT_MS = 120_000;

export function skipJsonFormatSteps(
  keyMergedPaths: readonly string[],
  reason: string,
): readonly TemplateUpgradeApplyStep[] {
  if (keyMergedPaths.length === 0) return [];
  return [
    createTemplateUpgradeApplyStep(JSON_FORMAT_STEP, false, "skipped", reason),
  ];
}

function admitPaths(
  worktree: string,
  keyMergedPaths: readonly string[],
): {
  readonly admitted: ReadonlyMap<string, Stats>;
  readonly refused: readonly TemplateUpgradeApplyStep[];
} {
  const admitted = new Map<string, Stats>();
  const refused: TemplateUpgradeApplyStep[] = [];
  for (const path of keyMergedPaths) {
    const admission = plainFileEntry(worktree, path);
    if (admission === "absent") continue;
    if ("refused" in admission) {
      refused.push(
        createTemplateUpgradeApplyStep(
          JSON_FORMAT_STEP,
          false,
          "skipped",
          admission.refused,
        ),
      );
    } else admitted.set(path, admission);
  }
  return { admitted, refused };
}

export function runJsonFormatStep(
  worktree: string,
  keyMergedPaths: readonly string[],
  env: ProcessEnvMap,
):
  | { readonly ok: true; readonly steps: readonly TemplateUpgradeApplyStep[] }
  | { readonly ok: false; readonly result: TemplateUpgradeBunResult } {
  const { admitted, refused } = admitPaths(worktree, keyMergedPaths);
  const paths = [...admitted.keys()];
  if (paths.length === 0) return { ok: true, steps: refused };
  const biome = join(worktree, BIOME_BIN);
  if (!existsSync(biome)) {
    return {
      ok: true,
      steps: [
        ...skipJsonFormatSteps(paths, `${BIOME_BIN} not found`),
        ...refused,
      ],
    };
  }
  const result = runWorktreeStep({
    worktree,
    command: [
      biome,
      "format",
      "--write",
      "--no-errors-on-unmatched",
      ...paths.map((path) => `./${path}`),
    ],
    label: JSON_FORMAT_STEP,
    timeoutMilliseconds: FORMAT_TIMEOUT_MS,
    env,
  });
  if (!result.ok) return { ok: false, result };
  const changed = plainFileIdentityChange(worktree, admitted);
  if (changed !== undefined) {
    const output = `${changed} is no longer the regular file with one link that ${JSON_FORMAT_STEP} was given`;
    return { ok: false, result: { ...result, ok: false, output } };
  }
  return {
    ok: true,
    steps: [
      createTemplateUpgradeApplyStep(JSON_FORMAT_STEP, true, "passed"),
      ...refused,
    ],
  };
}

function objectField(value: unknown, key: string): object | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const field: unknown = Reflect.get(value, key);
  return typeof field === "object" && field !== null ? field : undefined;
}

function lockfilePackages(
  lockfileText: string | undefined,
): object | undefined {
  if (lockfileText === undefined) return undefined;
  try {
    return objectField(Bun.JSONC.parse(lockfileText), "packages");
  } catch {
    return undefined;
  }
}

const EXACT_VERSION_SPEC = /^(?:npm:(.+)@)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

function exactPackageName(name: string, spec: string): string | undefined {
  if (name === "" || name === "agent-cli-kernel") return undefined;
  const matched = EXACT_VERSION_SPEC.exec(spec);
  if (matched === null) return undefined;
  return matched[1] ?? name;
}

function lockfileExactDependencyNames(
  packages: object,
  name: string,
): string[] {
  const entry: unknown = Reflect.get(packages, name);
  const meta: unknown = Array.isArray(entry) ? entry[2] : undefined;
  const result: string[] = [];
  for (const field of ["dependencies", "optionalDependencies"]) {
    const deps = objectField(meta, field);
    if (deps === undefined) continue;
    for (const [depName, spec] of Object.entries(deps)) {
      if (typeof spec !== "string") continue;
      const exact = exactPackageName(depName, spec);
      if (exact !== undefined) result.push(exact);
    }
  }
  return result;
}

function addLockfileDependencyClosure(
  lockfileText: string | undefined,
  excludes: Set<string>,
): void {
  const packages = lockfilePackages(lockfileText);
  if (packages === undefined) return;
  const queue = [...excludes];
  for (const name of queue) {
    for (const depName of lockfileExactDependencyNames(packages, name)) {
      if (!excludes.has(depName)) {
        excludes.add(depName);
        queue.push(depName);
      }
    }
  }
}

function readBunfigExcludes(worktree: string): string[] {
  const bunfigPath = join(worktree, "bunfig.toml");
  if (!existsSync(bunfigPath)) return [];
  try {
    const install = objectField(
      Bun.TOML.parse(readFileSync(bunfigPath, "utf8")),
      "install",
    );
    const existing: unknown =
      install === undefined
        ? undefined
        : Reflect.get(install, "minimumReleaseAgeExcludes");
    if (!Array.isArray(existing)) return [];
    return existing.filter(
      (item): item is string => typeof item === "string" && item !== "",
    );
  } catch {
    return [];
  }
}

export function bunInstallArgs(
  worktree: string,
  dependencyChanges: readonly PackageDependencyChange[],
  newLockfileText?: string,
): readonly string[] {
  const upgraded: string[] = [];
  for (const change of dependencyChanges) {
    if (change.section !== "devDependencies" || change.after === null) continue;
    const exact = exactPackageName(change.packageName, change.after);
    if (exact !== undefined) upgraded.push(exact);
  }
  if (upgraded.length === 0) return ["install"];
  const excludes = new Set(upgraded);
  addLockfileDependencyClosure(newLockfileText, excludes);
  for (const item of readBunfigExcludes(worktree)) excludes.add(item);
  return [
    "install",
    `--minimum-release-age-excludes=${[...excludes].join(",")}`,
  ];
}
