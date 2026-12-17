import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readKernelPin } from "../../src/pin/pin.ts";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import {
  git,
  gitEnv,
  gitResult,
  inherited,
  initRepository,
} from "./git-fixture.ts";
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
  for (const relativePath of [
    ...rootPointerSkills,
    ...pointerFaultPatches,
    ".agents/skills/kernel-work/SKILL.md",
  ]) {
    writeCopiedWithCommit(template, relativePath, commit);
  }
  return template;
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
  const pointerTest = "tests/template/pointer-skills/pointer-skills.test.ts";
  mkdirSync(dirname(join(template, pointerTest)), { recursive: true });
  cpSync(join(ROOT, pointerTest), join(template, pointerTest));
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
    writeFileSync(skillDest, shown.stdout);
  }
  initRepository(template);
}

function frontmatterLine(text: string, label: string): string | undefined {
  return new RegExp(`^${label}: (.*)$`, "m").exec(text)?.[1];
}

export async function verifyMovedTemplatePointers(
  template: string,
  kernelRepository: string,
  commit: string,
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
  const listed = gitResult(
    kernelRepository,
    "ls-tree",
    "--name-only",
    `${commit}:skills`,
  );
  const expectedSkills = listed.stdout.toString().trim().split("\n").sort();
  const templateSkills = readdirSync(
    join(template, "generated-repository/skills"),
  ).sort();
  const rootSkillChecks = expectedSkills.map((name) => {
    const pointer = readFileSync(
      join(template, ".agents/skills", name, "SKILL.md"),
      "utf8",
    );
    const full = git(
      kernelRepository,
      "show",
      `${commit}:skills/${name}/SKILL.md`,
    );
    return {
      name,
      sameName:
        frontmatterLine(pointer, "name") === frontmatterLine(full, "name"),
      sameDescription:
        frontmatterLine(pointer, "description") ===
        frontmatterLine(full, "description"),
      hasCommit: pointer.includes(`Pinned commit: \`${commit}\``),
    };
  });
  return {
    patchChecks,
    pointerSuiteExit: pointerSuite.exit,
    pointerSuiteStderr: pointerSuite.stderr,
    listedExit: listed.exitCode,
    listedStderr: listed.stderr.toString(),
    expectedSkills,
    templateSkills,
    rootSkillChecks,
  };
}
