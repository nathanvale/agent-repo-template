import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../kernel/kernel.ts";
import {
  fullSkillOf,
  regeneratePointerSkill,
} from "../shared/pointer-skill.ts";
import { SKILL_FOLDER } from "../shared/recipe.ts";

export type PinMoveFile = { readonly path: string; readonly text: string };

export type PointerMoveOutcome =
  | { readonly status: "updated"; readonly path: string; readonly text: string }
  | { readonly status: "unchanged"; readonly path: string }
  | { readonly status: "missing"; readonly path: string }
  | {
      readonly status: "unmatched";
      readonly path: string;
      readonly reason: string;
    };

const templatePointerSkillNames = ["agent-cli-kernel", "verify-cli"] as const;
const pinnedCommitLine = /^Pinned commit: `([^`\n]*)`$/m;
const pointerSkillPatchFolder = "tests/planted-faults/patches";

const pointerSkillPatches = [
  {
    path: `${pointerSkillPatchFolder}/a7f7872-verify-cli-pointer.patch`,
    pattern: /^(- {2}"commit": ")[0-9a-f]{40}(",)$/m,
    description: 'removed "commit" line in kernel-pin.json hunk',
  },
  {
    path: `${pointerSkillPatchFolder}/front-door-pointer-commit.patch`,
    pattern: /^(-Pinned commit: `)[0-9a-f]{40}(`)$/m,
    description: "removed Pinned commit line in verify-cli pointer hunk",
  },
  {
    path: `${pointerSkillPatchFolder}/front-door-pointer-full-skill.patch`,
    pattern: /^( Pinned commit: `)[0-9a-f]{40}(`)$/m,
    description: "context Pinned commit line in verify-cli pointer hunk",
  },
] as const;

function isErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    Object.getOwnPropertyDescriptor(error, "code")?.value === code
  );
}

function readUtf8IfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

function listDirectoryIfPresent(path: string): readonly string[] | undefined {
  try {
    return readdirSync(path).sort();
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

function syncPointerSkill(
  text: string,
  kernelRepository: string,
  kernelCommit: string,
  skillRelPath: string,
): string {
  const full = git(kernelRepository, "cat-file", [
    "-p",
    `${kernelCommit}:${skillRelPath}`,
  ]);
  return regeneratePointerSkill(
    text,
    kernelCommit,
    full.ok ? full.stdout.toString("utf8") : undefined,
  );
}

function planSingleTemplatePointerSkill(
  template: string,
  kernelRepository: string,
  kernelCommit: string,
  installedPrefix: string,
  name: string,
  required: boolean,
): PointerMoveOutcome | undefined {
  const relativePath = `${SKILL_FOLDER}/${name}/SKILL.md`;
  const before = readUtf8IfPresent(join(template, relativePath));
  if (before === undefined) {
    return required ? { status: "missing", path: relativePath } : undefined;
  }
  const fullSkill = fullSkillOf(before);
  if (fullSkill === undefined || !fullSkill.startsWith(installedPrefix)) {
    return required
      ? {
          status: "unmatched",
          path: relativePath,
          reason: `missing a Full skill line inside ${installedPrefix}`,
        }
      : undefined;
  }
  if (fullSkill.split("/").includes("..")) {
    return {
      status: "unmatched",
      path: relativePath,
      reason: `Full skill path ${fullSkill} traverses parent folders`,
    };
  }
  if (!pinnedCommitLine.test(before)) {
    return {
      status: "unmatched",
      path: relativePath,
      reason: "missing a Pinned commit line",
    };
  }
  const next = syncPointerSkill(
    before,
    kernelRepository,
    kernelCommit,
    fullSkill.slice(installedPrefix.length),
  );
  return next === before
    ? { status: "unchanged", path: relativePath }
    : { status: "updated", path: relativePath, text: next };
}

export function planTemplatePointerSkills(
  template: string,
  kernelRepository: string,
  kernelCommit: string,
  packageName: string,
): readonly PointerMoveOutcome[] {
  const entries = listDirectoryIfPresent(join(template, SKILL_FOLDER)) ?? [];
  const installedPrefix = `node_modules/${packageName}/`;
  const required = new Set<string>(templatePointerSkillNames);
  const candidateNames = [
    ...new Set([...templatePointerSkillNames, ...entries]),
  ].sort();
  const outcomes: PointerMoveOutcome[] = [];
  for (const name of candidateNames) {
    const outcome = planSingleTemplatePointerSkill(
      template,
      kernelRepository,
      kernelCommit,
      installedPrefix,
      name,
      required.has(name),
    );
    if (outcome !== undefined) outcomes.push(outcome);
  }
  return outcomes;
}

export function planPointerSkillPatches(
  template: string,
  kernelCommit: string,
): readonly PointerMoveOutcome[] {
  const outcomes: PointerMoveOutcome[] = [];
  for (const patch of pointerSkillPatches) {
    const before = readUtf8IfPresent(join(template, patch.path));
    if (before === undefined) {
      outcomes.push({ status: "missing", path: patch.path });
      continue;
    }
    if (!patch.pattern.test(before)) {
      outcomes.push({
        status: "unmatched",
        path: patch.path,
        reason: `does not hold the expected ${patch.description}`,
      });
      continue;
    }
    const next = before.replace(
      patch.pattern,
      (_, head: string, tail: string) => `${head}${kernelCommit}${tail}`,
    );
    outcomes.push(
      next === before
        ? { status: "unchanged", path: patch.path }
        : { status: "updated", path: patch.path, text: next },
    );
  }
  return outcomes;
}

export function pointerSkillFiles(
  repository: string,
  kernelRepository: string,
  kernelCommit: string,
  packageName: string,
  requirePlainEntry: (
    repository: string,
    relativePath: string,
    kind: "file" | "directory",
  ) => string,
): PinMoveFile[] {
  const folder = join(repository, SKILL_FOLDER);
  if (!existsSync(folder)) return [];
  requirePlainEntry(repository, SKILL_FOLDER, "directory");
  const installedPrefix = `node_modules/${packageName}/`;
  const planned: PinMoveFile[] = [];
  for (const name of readdirSync(folder).sort()) {
    const relativeSkill = `${SKILL_FOLDER}/${name}/SKILL.md`;
    const skillDir = join(folder, name);
    if (!existsSync(join(skillDir, "SKILL.md"))) continue;
    const file = requirePlainEntry(repository, relativeSkill, "file");
    const text = readFileSync(file, "utf8");
    const fullSkill = fullSkillOf(text);
    if (fullSkill === undefined || !fullSkill.startsWith(installedPrefix))
      continue;
    const next = syncPointerSkill(
      text,
      kernelRepository,
      kernelCommit,
      fullSkill.slice(installedPrefix.length),
    );
    if (next !== text) planned.push({ path: relativeSkill, text: next });
  }
  return planned;
}
