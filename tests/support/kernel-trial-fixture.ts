import { afterAll } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type KernelTrial,
  kernelTrial,
  type TrialPassed,
} from "../../src/kernel-trial/kernel-trial.ts";
import {
  generatedPin,
  kernelPinFile,
  readKernelPin,
} from "../../src/pin/pin.ts";
import type { KernelSeam } from "../../src/kernel/kernel.ts";
import { regeneratePointerSkill } from "../../src/shared/pointer-skill.ts";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import { gitEnv, gitResult } from "./git-fixture.ts";
import { withEnvironment } from "./recipe-fixture.ts";
import { testFolder } from "./test-folder.ts";
import {
  commitOn,
  fileAt,
  moveBranch,
  siblingKernel,
} from "./kernel-sibling.ts";

const trialInstallMilliseconds = 120_000;
const trialCheckMilliseconds = 240_000;
const trialMilliseconds = 4 * trialInstallMilliseconds + trialCheckMilliseconds;

export function trialTimeout(trials: number): number {
  return trials * trialMilliseconds + 30_000;
}

export function kernelTrials() {
  let cache: string | undefined;
  afterAll(() => {
    if (cache !== undefined) rmSync(cache, { recursive: true, force: true });
    cache = undefined;
  }, 60_000);
  const trialEnv = () => {
    cache ??= testFolder("bun-cache-");
    return { BUN_INSTALL_CACHE_DIR: cache };
  };
  const trialOf = (
    folder: string,
    kernel: KernelSeam,
    more: Omit<KernelTrial, "kernel" | "folder"> = {},
  ): Promise<TrialPassed> =>
    withEnvironment({ ...gitEnv, ...trialEnv() }, () =>
      kernelTrial({ kernel, folder, kernelFrom: "clone", ...more }),
    );
  return { trialOf, trialEnv };
}

export function oneDependencyChanged(root: string, base: string): string {
  const manifest = fileAt(root, base, "package.json");
  const changed = manifest.replace(
    '"@logtape/redaction": "2.4.2"',
    '"@logtape/redaction": "2.4.1"',
  );
  if (changed === manifest)
    throw new Error(`${base} does not name @logtape/redaction 2.4.2.`);
  const commit = commitOn(root, [base], "name another redaction version", {
    files: { "package.json": changed },
  });
  moveBranch(root, "one-dependency", commit);
  return commit;
}

export function withoutSkills(root: string, base: string): string {
  const commit = commitOn(root, [base], "drop the kernel skills folder", {
    remove: ["skills"],
  });
  moveBranch(root, "without-skills", commit);
  return commit;
}

export function foldersRenamed(root: string, base: string) {
  const manifest = fileAt(root, base, "package.json");
  const commit = commitOn(root, [base], "rename the kernel folder", {
    rename: ["kernel", "engine"],
    files: { "package.json": manifest.replaceAll('"./kernel/', '"./engine/') },
  });
  moveBranch(root, "renamed", commit);
  return {
    commit,
    declarationPath: "engine/config/kernel/kernel-declaration.json",
  };
}

const templatePointerSkills = [
  {
    path: ".agents/skills/agent-cli-kernel/SKILL.md",
    kernelPath: "skills/agent-cli-kernel/SKILL.md",
  },
  {
    path: ".agents/skills/verify-cli/SKILL.md",
    kernelPath: "skills/verify-cli/SKILL.md",
  },
] as const;

const templatePointerPatches = [
  "tests/planted-faults/patches/a7f7872-verify-cli-pointer.patch",
  "tests/planted-faults/patches/front-door-pointer-commit.patch",
  "tests/planted-faults/patches/front-door-pointer-full-skill.patch",
] as const;

function fullSkillAtCommit(
  commit: string,
  kernelPath: string,
): string | undefined {
  try {
    const shown = gitResult(siblingKernel(), "show", `${commit}:${kernelPath}`);
    return shown.exitCode === 0 ? shown.stdout.toString("utf8") : undefined;
  } catch {
    return undefined;
  }
}

export function pinnedTemplate(
  folder: string,
  commit: string,
  carryOutIdentity: string,
): string {
  const pin = readKernelPin(ROOT);
  const spec = generatedPin(pin, commit);
  const shortCommit = commit.slice(0, 7);
  writeFileSync(
    join(folder, kernelPinFile),
    `${JSON.stringify({ ...pin, commit, carryOutIdentity }, null, 2)}\n`,
  );
  writeFileSync(
    join(folder, "package.json"),
    `${JSON.stringify({ dependencies: { "agent-cli-kernel": spec } }, null, 2)}\n`,
  );
  writeFileSync(
    join(folder, "bun.lock"),
    `{\n  "workspaces": {\n    "": {\n      "dependencies": {\n        "agent-cli-kernel": "${spec}",\n      },\n    },\n  },\n  "packages": {\n    "agent-cli-kernel": ["agent-cli-kernel@${spec.slice(0, -40)}${shortCommit}", {}, "nathanvale-agent-cli-kernel-${shortCommit}", "sha512-fixture"],\n  },\n}\n`,
  );
  for (const skill of templatePointerSkills) {
    const destination = join(folder, skill.path);
    mkdirSync(dirname(destination), { recursive: true });
    const base = readFileSync(join(ROOT, skill.path), "utf8");
    writeFileSync(
      destination,
      regeneratePointerSkill(
        base,
        commit,
        fullSkillAtCommit(commit, skill.kernelPath),
      ),
    );
  }
  for (const relativePath of templatePointerPatches) {
    const destination = join(folder, relativePath);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(
      destination,
      readFileSync(join(ROOT, relativePath), "utf8").replaceAll(
        pin.commit,
        commit,
      ),
    );
  }
  return folder;
}
