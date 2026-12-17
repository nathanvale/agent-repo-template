import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { kernelPinFile, readKernelPin } from "../../src/pin/pin.ts";
import { regeneratePointerSkill } from "../../src/shared/pointer-skill.ts";
import {
  KERNEL_LOCKFILE,
  WORKSPACE_KERNEL_LOCKFILE,
} from "../../src/shared/recipe.ts";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import { gitEnv, gitResult, inherited, initRepository } from "./git-fixture.ts";
import { pinnedTemplate } from "./kernel-trial-fixture.ts";
import { spawnBounded } from "./process.ts";

const { commit: rootCommit } = readKernelPin(ROOT);

export const rootPointerSkills = [
  ".agents/skills/agent-cli-kernel/SKILL.md",
  ".agents/skills/verify-cli/SKILL.md",
] as const;

export const pointerFaultPatches = [
  "tests/planted-faults/patches/a7f7872-verify-cli-pointer.patch",
  "tests/planted-faults/patches/front-door-pointer-commit.patch",
  "tests/planted-faults/patches/front-door-pointer-full-skill.patch",
] as const;

const pointerAtPinDependencies = [
  "src",
  "scripts",
  "generated-repository/scripts",
  "tests/support",
  "tests/template/pointer-skills/pointer-skills.test.ts",
  "tests/template/kernel-pin/pointer-skills-at-pin.test.ts",
] as const;

function writeCopiedWithCommit(
  template: string,
  relativePath: string,
  commit: string,
): void {
  const destination = join(template, relativePath);
  mkdirSync(dirname(destination), { recursive: true });
  const text = readFileSync(join(ROOT, relativePath), "utf8").replaceAll(
    rootCommit,
    commit,
  );
  writeFileSync(destination, text);
}

export function templateWithPointers(
  folder: string,
  commit: string,
  carryOutIdentity: string,
): string {
  const template = pinnedTemplate(folder, commit, carryOutIdentity);
  writeCopiedWithCommit(
    template,
    ".agents/skills/kernel-work/SKILL.md",
    commit,
  );
  return template;
}

export function templateBytesSnapshot(
  template: string,
): Readonly<Record<string, string>> {
  const tracked = [
    KERNEL_LOCKFILE,
    WORKSPACE_KERNEL_LOCKFILE,
    "bun.lock",
    "package.json",
    kernelPinFile,
    ...rootPointerSkills,
    ...pointerFaultPatches,
  ];
  const snapshot: Record<string, string> = {};
  for (const relativePath of tracked) {
    const fullPath = join(template, relativePath);
    snapshot[relativePath] = existsSync(fullPath)
      ? readFileSync(fullPath, "utf8")
      : "none";
  }
  return snapshot;
}

export function installPointerVerificationFiles(
  template: string,
  kernelRepository: string,
  commit: string,
): void {
  cpSync(join(ROOT, "AGENTS.md"), join(template, "AGENTS.md"));
  cpSync(
    join(ROOT, "generated-repository/skills"),
    join(template, "generated-repository/skills"),
    { recursive: true },
  );
  for (const relativePath of pointerAtPinDependencies) {
    const destination = join(template, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(join(ROOT, relativePath), destination, { recursive: true });
  }
  const installedKernel = join(template, "node_modules/agent-cli-kernel");
  mkdirSync(installedKernel, { recursive: true });
  writeFileSync(
    join(installedKernel, ".bun-tag"),
    `nathanvale-agent-cli-kernel-${commit.slice(0, 7)}\n`,
  );
  for (const name of ["agent-cli-kernel", "verify-cli"]) {
    const skillDest = join(installedKernel, "skills", name, "SKILL.md");
    mkdirSync(dirname(skillDest), { recursive: true });
    const shown = gitResult(
      kernelRepository,
      "show",
      `${commit}:skills/${name}/SKILL.md`,
    );
    if (shown.exitCode !== 0) {
      throw new Error(
        `Could not read ${commit}:skills/${name}/SKILL.md: ${shown.stderr.toString()}`,
      );
    }
    const fullText = shown.stdout.toString("utf8");
    writeFileSync(skillDest, shown.stdout);
    const generatedSkill = join(
      template,
      "generated-repository/skills",
      name,
      "SKILL.md",
    );
    writeFileSync(
      generatedSkill,
      regeneratePointerSkill(
        readFileSync(generatedSkill, "utf8"),
        "__KERNEL_COMMIT__",
        fullText,
      ),
    );
  }
  initRepository(template);
}

export async function verifyMovedTemplatePointers(
  template: string,
  kernelRepository: string,
) {
  const patchChecks = pointerFaultPatches.map((patchPath) => {
    const check = gitResult(template, "apply", "--check", patchPath);
    return {
      patchPath,
      exitCode: check.exitCode,
      stderr: check.stderr.toString(),
    };
  });
  const pointerSuite = await spawnBounded(
    [
      process.execPath,
      "test",
      "tests/template/pointer-skills/pointer-skills.test.ts",
    ],
    {
      cwd: template,
      env: { ...inherited(), ...gitEnv },
      boundMilliseconds: 30_000,
    },
  );
  const pointerSkillsAtPinSuite = await spawnBounded(
    [
      process.execPath,
      "test",
      "tests/template/kernel-pin/pointer-skills-at-pin.test.ts",
    ],
    {
      cwd: template,
      env: {
        ...inherited(),
        ...gitEnv,
        KERNEL_REPOSITORY: kernelRepository,
      },
      boundMilliseconds: 30_000,
    },
  );
  return {
    patchChecks,
    pointerSuiteExit: pointerSuite.exit,
    pointerSuiteStderr: `${pointerSuite.stderr}${pointerSuite.stdout}`,
    pointerSkillsAtPinExit: pointerSkillsAtPinSuite.exit,
    pointerSkillsAtPinStderr: `${pointerSkillsAtPinSuite.stderr}${pointerSkillsAtPinSuite.stdout}`,
  };
}
