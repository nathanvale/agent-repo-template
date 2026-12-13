import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../kernel/kernel.ts";
import {
  fullSkillOf,
  regeneratePointerSkill,
} from "../shared/pointer-skill.ts";
import { SKILL_FOLDER } from "../shared/recipe.ts";

export type PinMoveFile = { readonly path: string; readonly text: string };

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
