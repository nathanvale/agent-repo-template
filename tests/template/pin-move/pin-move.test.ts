import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { kernelPinFile, readKernelPin } from "../../../src/pin/pin.ts";
import type { TrialPassed } from "../../../src/kernel-trial/kernel-trial.ts";
import { TrialRefusal } from "../../../src/kernel-trial/kernel-trial.ts";
import { movePin, PinRefusal } from "../../../src/pin/move.ts";
import {
  KERNEL_LOCKFILE,
  WORKSPACE_KERNEL_LOCKFILE,
} from "../../../src/shared/recipe.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  git,
  gitEnv,
  gitOutput,
  inherited,
} from "../../support/git-fixture.ts";
import {
  commitOn,
  kernelClone,
  moveBranch,
  trialBase,
} from "../../support/kernel-sibling.ts";
import {
  foldersRenamed,
  oneDependencyChanged,
  pinnedTemplate,
  kernelTrials,
  trialTimeout,
} from "../../support/kernel-trial-fixture.ts";
import {
  installPointerVerificationFiles,
  pointerFaultPatches,
  rootPointerSkills,
  templateBytesSnapshot,
  templateWithPointers,
  verifyMovedTemplatePointers,
} from "../../support/pin-move-pointer-fixture.ts";
import { spawnBounded } from "../../support/process.ts";
import { callInCopy, templateCopy } from "../../support/template-copy.ts";
import { testFolder } from "../../support/test-folder.ts";

const { carryOutIdentity } = readKernelPin(ROOT);
const folder = ownedFolders();
const { trialOf, trialEnv } = kernelTrials();
const pinFile = kernelPinFile;
let work = "";
let changed = "";
let notOnMain = "";
let branchCommit = "";
let renamed = { commit: "", declarationPath: "" };
let repository = "";
let renaming = "";
const trials = new Map<string, Promise<TrialPassed>>();

function trialAt(commit: string): Promise<TrialPassed> {
  const kept = trials.get(commit);
  if (kept !== undefined) return kept;
  const declarationPath =
    commit === renamed.commit
      ? { declarationPath: renamed.declarationPath }
      : {};
  const trial = trialOf(
    join(work, `trial-${trials.size}`),
    { repository: commit === renamed.commit ? renaming : repository, commit },
    declarationPath,
  );
  trials.set(commit, trial);
  return trial;
}

beforeAll(() => {
  work = testFolder("pin-move-");
  repository = kernelClone(join(work, "moved"), trialBase);
  changed = oneDependencyChanged(repository, trialBase);
  moveBranch(repository, "main", changed);
  branchCommit = changed;
  notOnMain = commitOn(repository, [changed], "not on main");
  moveBranch(repository, "side", notOnMain);
  renaming = kernelClone(join(work, "renamed"), trialBase);
  renamed = foldersRenamed(renaming, trialBase);
  moveBranch(renaming, "main", renamed.commit);
});

afterAll(() => {
  if (work !== "") rmSync(work, { recursive: true, force: true });
}, 60_000);

function bytesOf(template: string) {
  const held = (path: string) =>
    existsSync(join(template, path))
      ? readFileSync(join(template, path))
      : "none";
  return {
    lockfile: held(KERNEL_LOCKFILE),
    workspaceLockfile: held(WORKSPACE_KERNEL_LOCKFILE),
    pin: readFileSync(join(template, pinFile), "utf8"),
  };
}

function trialBytes(trial: TrialPassed) {
  return {
    lockfile: Buffer.from(trial.lockfile),
    workspaceLockfile: Buffer.from(trial.workspaceLockfile),
  };
}

function kernelEntriesOf(template: string) {
  const read = (path: string, ...keys: readonly string[]): unknown =>
    keys.reduce<unknown>(
      (value, key) => Reflect.get(Object(value), key),
      Bun.JSONC.parse(readFileSync(join(template, path), "utf8")),
    );
  return {
    onePackage: read(
      KERNEL_LOCKFILE,
      "workspaces",
      "",
      "dependencies",
      "agent-cli-kernel",
    ),
    workspace: read(WORKSPACE_KERNEL_LOCKFILE, "catalog", "agent-cli-kernel"),
    resolved: [KERNEL_LOCKFILE, WORKSPACE_KERNEL_LOCKFILE].map((path) =>
      read(path, "packages", "agent-cli-kernel", "0"),
    ),
  };
}

function refusalOf(trial: TrialPassed, template: string) {
  try {
    movePin(trial, template, branchCommit);
  } catch (error) {
    if (error instanceof PinRefusal || error instanceof TrialRefusal)
      return { code: error.code, message: error.message };
    throw error;
  }
  return "no refusal";
}

describe("the pin move", () => {
  test(
    "refuses a record of a passed trial with a field replaced, and writes the bytes the trial qualified whatever is done to a copy it gave out",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      const trial = await trialAt(changed);
      const forged = { ...trial, kernel: { repository, commit: notOnMain } };
      const before = bytesOf(template);
      expect(refusalOf(forged, template)).toEqual({
        code: "trial_failed",
        message:
          "That record of a passed kernel trial was not made by the kernel trial. Repair: Correct the kernel commit, or the template files the trial copies, until that step passes, then run the kernel trial again. The pin does not move until it passes.",
      });
      expect(bytesOf(template)).toEqual(before);
      trial.lockfile.fill(0);
      trial.workspaceLockfile.fill(0);
      expect(Object.isFrozen(trial)).toBe(true);
      expect(Object.isFrozen(trial.kernel)).toBe(true);
      movePin(trial, template, branchCommit);
      expect(bytesOf(template)).toMatchObject(
        trialBytes(await trialAt(changed)),
      );
      expect(
        [trial.lockfile, trial.workspaceLockfile].map((bytes) =>
          Buffer.from(bytes).every((byte) => byte === 0),
        ),
      ).toEqual([false, false]);
    },
    trialTimeout(1),
  );

  test(
    "given a passed trial of the pinned commit, writes both its lockfiles into a template that has none, and leaves the pin unchanged",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      const pin = bytesOf(template).pin;
      const { written } = movePin(
        await trialAt(trialBase),
        template,
        branchCommit,
      );
      expect(written).toEqual([KERNEL_LOCKFILE, WORKSPACE_KERNEL_LOCKFILE]);
      expect(bytesOf(template)).toEqual({
        ...trialBytes(await trialAt(trialBase)),
        pin,
      });
    },
    trialTimeout(1),
  );

  test(
    "run twice with the same target, changes nothing the second time",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      movePin(await trialAt(changed), template, branchCommit);
      const before = bytesOf(template);
      for (const path of [
        KERNEL_LOCKFILE,
        WORKSPACE_KERNEL_LOCKFILE,
        "bun.lock",
        "package.json",
        ...rootPointerSkills,
        ...pointerFaultPatches,
        pinFile,
      ])
        chmodSync(join(template, path), 0o444);
      expect(
        movePin(await trialAt(changed), template, branchCommit).written,
      ).toEqual([]);
      expect(bytesOf(template)).toEqual(before);
    },
    trialTimeout(1),
  );

  test(
    "to a commit whose one dependency changed, writes the new lockfile and the new pin, and reports the changed file and the kernel's log line",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      const { written, report } = movePin(
        await trialAt(changed),
        template,
        branchCommit,
      );
      expect(written).toEqual([
        KERNEL_LOCKFILE,
        WORKSPACE_KERNEL_LOCKFILE,
        "bun.lock",
        "package.json",
        ...rootPointerSkills,
        ...pointerFaultPatches,
        pinFile,
      ]);
      expect(bytesOf(template)).toMatchObject(
        trialBytes(await trialAt(changed)),
      );
      expect(readKernelPin(template).commit).toBe(changed);
      expect(report).toEqual({
        from: trialBase,
        to: changed,
        added: [],
        changed: ["package.json"],
        removed: [],
        log: [
          `${git(repository, "rev-parse", "--short", changed)} name another redaction version`,
        ],
      });
    },
    trialTimeout(1),
  );

  test(
    "writes the changed kernel lockfile first and the pin last",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      const { pin } = bytesOf(template);
      chmodSync(join(template, pinFile), 0o444);
      const trial = await trialAt(changed);
      expect(() => movePin(trial, template, branchCommit)).toThrow("EACCES");
      expect(bytesOf(template)).toEqual({ ...trialBytes(trial), pin });
    },
    trialTimeout(1),
  );

  test(
    "leaves both kernel lockfiles naming the kernel at the same commit, the one the pin moved to",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      movePin(await trialAt(trialBase), template, branchCommit);
      const before = kernelEntriesOf(template);
      movePin(await trialAt(changed), template, branchCommit);
      const after = kernelEntriesOf(template);
      expect({
        before: [before.onePackage, before.workspace].map((entry) =>
          String(entry).endsWith(`#${trialBase}`),
        ),
        after: [after.onePackage, after.workspace].map((entry) =>
          String(entry).endsWith(`#${changed}`),
        ),
        same: [
          after.onePackage === after.workspace,
          after.resolved[0] === after.resolved[1],
        ],
        moved: after.resolved[0] !== before.resolved[0],
      }).toEqual({
        before: [true, true],
        after: [true, true],
        same: [true, true],
        moved: true,
      });
    },
    trialTimeout(2),
  );

  test(
    "never changes the carry-out identity",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      movePin(await trialAt(changed), template, branchCommit);
      expect(readKernelPin(template)).toMatchObject({
        commit: changed,
        carryOutIdentity,
      });
    },
    trialTimeout(1),
  );

  test(
    "to a commit the pin's branch does not reach is refused, and writes nothing",
    async () => {
      const template = pinnedTemplate(
        folder("pin-move-"),
        trialBase,
        carryOutIdentity,
      );
      const before = bytesOf(template);
      expect(refusalOf(await trialAt(notOnMain), template)).toEqual({
        code: "kernel_commit_unreachable",
        message: `Commit ${notOnMain} is not reachable from ${branchCommit}, where branch main points on the pin's remote, in the git repository at ${repository}. Repair: Give a commit that branch reaches on the pin's remote. Push the commit there first if it is only local.`,
      });
      expect(bytesOf(template)).toEqual(before);
    },
    trialTimeout(1),
  );

  test(
    "to a commit before the carry-out commit is refused, and writes nothing",
    async () => {
      const template = pinnedTemplate(folder("pin-move-"), changed, changed);
      const before = bytesOf(template);
      expect(refusalOf(await trialAt(trialBase), template)).toEqual({
        code: "kernel_commit_before_carry_out",
        message: `Commit ${trialBase} does not have the carry-out commit ${changed} as an ancestor in the git repository at ${repository}. Repair: Give the carry-out commit or a later commit on the pin's branch. A pin never names a commit from before the carry-out.`,
      });
      expect(bytesOf(template)).toEqual(before);
    },
    trialTimeout(1),
  );

  test(
    "to a kernel commit whose folders were renamed passes, and the template changes only the pin, the lockfiles and the one place that holds the kernel declaration's path, after which Bootstrap reads the renamed kernel",
    async () => {
      const copy = templateCopy(folder("pin-move-"));
      pinnedTemplate(copy, trialBase, carryOutIdentity);
      git(copy, "commit", "--quiet", "--all", "--allow-empty", "-m", "pin it");
      const before = git(copy, "rev-parse", "HEAD");
      const reader = join(copy, "src/kernel/kernel.ts");
      const held = readFileSync(reader, "utf8");
      writeFileSync(
        reader,
        held.replace(
          '"kernel/config/kernel/kernel-declaration.json"',
          JSON.stringify(renamed.declarationPath),
        ),
      );
      git(copy, "commit", "--quiet", "--all", "-m", "the renamed path");
      const script = `const { kernelTrial } = await import(${JSON.stringify(join(copy, "src/kernel-trial/kernel-trial.ts"))});
const { movePin } = await import(${JSON.stringify(join(copy, "src/pin/move.ts"))});
const trial = await kernelTrial({ kernel: { repository: ${JSON.stringify(renaming)}, commit: ${JSON.stringify(renamed.commit)} }, folder: ${JSON.stringify(join(copy, "..", "trial"))}, kernelFrom: "clone" });
process.stdout.write(JSON.stringify(movePin(trial, ${JSON.stringify(copy)}, ${JSON.stringify(renamed.commit)}).written));`;
      const moved = await spawnBounded([process.execPath, "--eval", script], {
        cwd: copy,
        env: { ...inherited(), ...gitEnv, ...trialEnv() },
        boundMilliseconds: trialTimeout(1) - 20_000,
        processGroup: true,
      });
      expect(moved).toMatchObject({
        exit: 0,
        stdout: JSON.stringify([
          KERNEL_LOCKFILE,
          WORKSPACE_KERNEL_LOCKFILE,
          "bun.lock",
          "package.json",
          ...rootPointerSkills,
          ...pointerFaultPatches,
          pinFile,
        ]),
      });
      git(copy, "add", "--all");
      expect(
        gitOutput(copy, "diff", "--cached", "--name-only", before)
          .split("\n")
          .filter((line) => line !== "")
          .sort(),
      ).toEqual(
        [
          KERNEL_LOCKFILE,
          WORKSPACE_KERNEL_LOCKFILE,
          "bun.lock",
          "package.json",
          ...rootPointerSkills,
          ...pointerFaultPatches,
          pinFile,
          "src/kernel/kernel.ts",
        ].sort(),
      );
      expect(
        await callInCopy(
          copy,
          "src/bootstrap/bootstrap.ts",
          "bootstrapWithKernel",
          {
            destination: join(copy, "..", "made"),
            sourcePacket: "/abs/packets/demo",
            kernel: { repository: renaming, commit: renamed.commit },
            lockfile: "committed",
          },
        ),
      ).toMatchObject({ returned: { status: "created" } });
    },
    trialTimeout(1),
  );

  test(
    "updates root pointer skills and pointer-skill fault patches so independent pointer checks and git apply --check pass with no manual edits, and is idempotent",
    async () => {
      const template = templateWithPointers(
        folder("pin-move-pointers-"),
        trialBase,
        carryOutIdentity,
      );
      installPointerVerificationFiles(template, repository, changed);
      const kernelWorkBefore = readFileSync(
        join(template, ".agents/skills/kernel-work/SKILL.md"),
        "utf8",
      );
      const { written } = movePin(
        await trialAt(changed),
        template,
        branchCommit,
      );
      expect(written).toEqual([
        KERNEL_LOCKFILE,
        WORKSPACE_KERNEL_LOCKFILE,
        "bun.lock",
        "package.json",
        ...rootPointerSkills,
        ...pointerFaultPatches,
        pinFile,
      ]);
      expect(
        readFileSync(
          join(template, ".agents/skills/kernel-work/SKILL.md"),
          "utf8",
        ),
      ).toBe(kernelWorkBefore);
      const verified = await verifyMovedTemplatePointers(template, repository);
      expect(verified.patchChecks).toEqual(
        pointerFaultPatches.map((patchPath) => ({
          patchPath,
          exitCode: 0,
          stderr: "",
        })),
      );
      expect(verified.pointerSuiteExit, verified.pointerSuiteStderr).toBe(0);
      expect(
        verified.pointerSkillsAtPinExit,
        verified.pointerSkillsAtPinStderr,
      ).toBe(0);
      expect(
        movePin(await trialAt(changed), template, branchCommit).written,
      ).toEqual([]);
    },
    trialTimeout(1),
  );

  test(
    "refuses with pointer_skill_unreadable and writes nothing when a root pointer skill is missing, lacks a Pinned commit line, or traverses parent folders",
    async () => {
      const missingTemplate = templateWithPointers(
        folder("pin-move-pointers-"),
        trialBase,
        carryOutIdentity,
      );
      rmSync(join(missingTemplate, ".agents/skills/verify-cli/SKILL.md"));
      const missingBefore = templateBytesSnapshot(missingTemplate);
      const missingRefusal = refusalOf(await trialAt(changed), missingTemplate);
      expect(missingRefusal).toMatchObject({
        code: "pointer_skill_unreadable",
      });
      expect(String(Reflect.get(Object(missingRefusal), "message"))).toContain(
        ".agents/skills/verify-cli/SKILL.md",
      );
      expect(String(Reflect.get(Object(missingRefusal), "message"))).toContain(
        "Repair:",
      );
      expect(templateBytesSnapshot(missingTemplate)).toEqual(missingBefore);

      const malformedTemplate = templateWithPointers(
        folder("pin-move-pointers-"),
        trialBase,
        carryOutIdentity,
      );
      const skillPath = join(
        malformedTemplate,
        ".agents/skills/agent-cli-kernel/SKILL.md",
      );
      writeFileSync(
        skillPath,
        readFileSync(skillPath, "utf8").replace(/^Pinned commit: .*$/m, ""),
      );
      const malformedBefore = templateBytesSnapshot(malformedTemplate);
      const malformedRefusal = refusalOf(
        await trialAt(changed),
        malformedTemplate,
      );
      expect(malformedRefusal).toMatchObject({
        code: "pointer_skill_unreadable",
      });
      expect(
        String(Reflect.get(Object(malformedRefusal), "message")),
      ).toContain("Pinned commit");
      expect(templateBytesSnapshot(malformedTemplate)).toEqual(malformedBefore);

      const traversalTemplate = templateWithPointers(
        folder("pin-move-pointers-"),
        trialBase,
        carryOutIdentity,
      );
      const traversalSkill = join(
        traversalTemplate,
        ".agents/skills/verify-cli/SKILL.md",
      );
      writeFileSync(
        traversalSkill,
        readFileSync(traversalSkill, "utf8").replace(
          /^Full skill: .*$/m,
          "Full skill: `node_modules/agent-cli-kernel/../escape/SKILL.md`",
        ),
      );
      const traversalBefore = templateBytesSnapshot(traversalTemplate);
      const traversalRefusal = refusalOf(
        await trialAt(changed),
        traversalTemplate,
      );
      expect(traversalRefusal).toMatchObject({
        code: "pointer_skill_unreadable",
      });
      expect(
        String(Reflect.get(Object(traversalRefusal), "message")),
      ).toContain("traverses parent folders");
      expect(templateBytesSnapshot(traversalTemplate)).toEqual(traversalBefore);
    },
    trialTimeout(1),
  );

  test(
    "refuses with pointer_skill_patch_unreadable and writes nothing when a pointer-skill fault patch is missing or unmatched",
    async () => {
      const unmatchedTemplate = templateWithPointers(
        folder("pin-move-pointers-"),
        trialBase,
        carryOutIdentity,
      );
      writeFileSync(
        join(
          unmatchedTemplate,
          "tests/planted-faults/patches/front-door-pointer-commit.patch",
        ),
        "diff --git a/x b/x\n--- a/x\n+++ b/x\n",
      );
      const unmatchedBefore = templateBytesSnapshot(unmatchedTemplate);
      const unmatchedRefusal = refusalOf(
        await trialAt(changed),
        unmatchedTemplate,
      );
      expect(unmatchedRefusal).toMatchObject({
        code: "pointer_skill_patch_unreadable",
      });
      expect(
        String(Reflect.get(Object(unmatchedRefusal), "message")),
      ).toContain("front-door-pointer-commit.patch");
      expect(
        String(Reflect.get(Object(unmatchedRefusal), "message")),
      ).toContain("Repair:");
      expect(templateBytesSnapshot(unmatchedTemplate)).toEqual(unmatchedBefore);

      const missingTemplate = templateWithPointers(
        folder("pin-move-pointers-"),
        trialBase,
        carryOutIdentity,
      );
      rmSync(
        join(
          missingTemplate,
          "tests/planted-faults/patches/a7f7872-verify-cli-pointer.patch",
        ),
      );
      const missingBefore = templateBytesSnapshot(missingTemplate);
      const missingRefusal = refusalOf(await trialAt(changed), missingTemplate);
      expect(missingRefusal).toMatchObject({
        code: "pointer_skill_patch_unreadable",
      });
      expect(String(Reflect.get(Object(missingRefusal), "message"))).toContain(
        "a7f7872-verify-cli-pointer.patch",
      );
      expect(templateBytesSnapshot(missingTemplate)).toEqual(missingBefore);
    },
    trialTimeout(1),
  );
});
