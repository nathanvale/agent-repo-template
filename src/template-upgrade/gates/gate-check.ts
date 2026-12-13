import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  type Stats,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TemplateChangesetEntry } from "../../shared/changesets.ts";
import { RECORDED_HITS_FILES } from "../../shared/recipe.ts";
import {
  isStaleRecordedHitWeedFailure,
  onlyTemplateAddedIgnorePatternFindings,
} from "./fallow-ignore.ts";
import {
  classifyTemplateUpgradeGateMatch,
  matchTemplateUpgradeGateFailureAsync,
  parseTemplateUpgradeGateRun,
  readPackageScriptMap,
  type TemplateUpgradeGateName,
  type TemplateUpgradeGateProblem,
  type TemplateUpgradeGateResult,
} from "./gates.ts";
import {
  formatTemplateUpgradeCommand,
  type ProcessEnvMap,
  runGitCommand,
} from "../git.ts";
import { checkLimitRefusal, type TemplateUpgradeInputs } from "../inputs.ts";
import {
  bunInstallArgs,
  JSON_FORMAT_STEP,
  runJsonFormatStep,
  skipJsonFormatSteps,
} from "../merge/json-format.ts";
import type { PackageDependencyChange } from "../merge/json-merge.ts";
import type {
  TemplateUpgradeCopyChange,
  TemplateUpgradeRow,
} from "../merge/merge.ts";
import { plainFileIdentityChange, plainFileEntry } from "../plain-file.ts";
import {
  createTemplateUpgradeApplyRun,
  createTemplateUpgradeApplyStep,
  type TemplateUpgradeApplyRun,
  type TemplateUpgradeApplyStep,
  type TemplateUpgradeStepCommand,
} from "../report.ts";
import {
  RECORDED_HITS_STEP,
  recordedHitsRecordedBeforeRepair,
  recordedHitsRequestFor,
  runRecordedHitsRepairStep,
  runRecordedHitsStep,
} from "../recorded-hits/recorded-hits.ts";
import {
  runBunStep,
  runWorktreeStep,
  type TemplateUpgradeBunResult,
} from "../worktree.ts";

const FALLOW_AUDIT_STEP = "fallow audit";
const FALLOW_BIN = "node_modules/.bin/fallow";
const INSTALL_TIMEOUT_MS = 120_000;

type CheckLimitInputs = Pick<
  TemplateUpgradeInputs,
  "repository" | "targetCommit" | "checkLimitSeconds"
>;

function checkTimeoutMessage(label: string, inputs: CheckLimitInputs): string {
  const target7 = inputs.targetCommit.slice(0, 7);
  const recover = formatTemplateUpgradeCommand(
    "recover",
    inputs.repository,
    target7,
  );
  const apply = formatTemplateUpgradeCommand(
    "apply",
    inputs.repository,
    target7,
  );
  return `${checkLimitRefusal(label, inputs.checkLimitSeconds)}; raising it in the upgrade worktree does nothing. Repair: run ${recover} to clear this attempt, raise templateUpgrade.checkTimeoutSeconds in ${join(inputs.repository, "package.json")} and commit it, then run ${apply} again.`;
}

const GATE_SCRIPT_ARGS: Readonly<
  Record<TemplateUpgradeGateName, readonly string[]>
> = {
  lint: ["run", "lint"],
  format: ["run", "format:check"],
  typecheck: ["run", "typecheck"],
  fallow: ["run", "--silent", "quality:fallow"],
};

const GATE_PACKAGE_SCRIPTS: Readonly<
  Record<TemplateUpgradeGateName, readonly string[]>
> = {
  lint: ["lint"],
  format: ["format:check"],
  typecheck: ["typecheck"],
  fallow: ["quality:fallow", "quality:fallow:record-hits"],
};

function overlayGatePackageScripts(
  scratch: string,
  worktree: string,
  gate: TemplateUpgradeGateName,
): boolean {
  const targetPath = join(scratch, "package.json");
  const sourcePath = join(worktree, "package.json");
  const sourceScripts = readPackageScriptMap(readFileSync(sourcePath, "utf8"));
  if (sourceScripts === undefined) return false;
  const targetText = readFileSync(targetPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(targetText);
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  const targetObj = Object.fromEntries(Object.entries(parsed));
  const nextScripts = { ...(readPackageScriptMap(targetText) ?? {}) };
  for (const key of GATE_PACKAGE_SCRIPTS[gate]) {
    if (Object.hasOwn(sourceScripts, key)) {
      nextScripts[key] = sourceScripts[key];
    }
  }
  targetObj.scripts = nextScripts;
  writeFileSync(targetPath, `${JSON.stringify(targetObj, null, 2)}\n`);
  return true;
}

type GateFileEntries = {
  readonly path: string;
  readonly source: Stats | "absent";
  readonly destination: Stats | "absent";
};

function admitGateFiles(
  scratch: string,
  worktree: string,
  paths: readonly string[],
): readonly GateFileEntries[] | { readonly refused: string } {
  const admitted: GateFileEntries[] = [];
  for (const path of paths) {
    const source = plainFileEntry(worktree, path);
    if (source !== "absent" && "refused" in source) {
      return { refused: `${source.refused} in the upgrade worktree` };
    }
    const destination = plainFileEntry(scratch, path);
    if (destination !== "absent" && "refused" in destination) {
      return { refused: `${destination.refused} at HEAD` };
    }
    admitted.push({ path, source, destination });
  }
  return admitted;
}

function copyGateFilesToScratch(
  scratch: string,
  worktree: string,
  gate: TemplateUpgradeGateName,
  gateFiles: readonly string[],
): ReadonlyMap<string, Stats> | { readonly refused: string } {
  const extraFiles = gate === "fallow" ? RECORDED_HITS_FILES : [];
  const paths = [...new Set([...gateFiles, ...extraFiles])];
  const admitted = admitGateFiles(scratch, worktree, paths);
  if ("refused" in admitted) return admitted;
  const written = new Map<string, Stats>();
  for (const { path, source, destination } of admitted) {
    const target = join(scratch, path);
    if (path === "package.json") {
      if (source === "absent" || destination === "absent") continue;
      if (overlayGatePackageScripts(scratch, worktree, gate)) {
        written.set(path, lstatSync(target));
      }
      continue;
    }
    if (source === "absent") {
      rmSync(target, { force: true });
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(worktree, path), target);
    written.set(path, lstatSync(target));
  }
  return written;
}

type PredatedGateProbe =
  | { readonly problems?: readonly TemplateUpgradeGateProblem[] }
  | { readonly refused: string };

type PredatedGateProbeOptions = {
  readonly repository: string;
  readonly repositoryHead: string;
  readonly worktree: string;
  readonly gate: TemplateUpgradeGateName;
  readonly gateFiles: readonly string[];
  readonly env: ProcessEnvMap;
  readonly timeoutMilliseconds: number;
};

function checkOutHead(
  scratchParent: string,
  scratch: string,
  options: PredatedGateProbeOptions,
): boolean {
  const limits = {
    env: options.env,
    timeoutMilliseconds: options.timeoutMilliseconds,
  };
  const cloned = runGitCommand(
    scratchParent,
    [
      "clone",
      "--quiet",
      "--shared",
      "--no-checkout",
      options.repository,
      scratch,
    ],
    limits,
  );
  if (cloned.timedOut || cloned.exitCode !== 0) return false;
  const checkedOut = runGitCommand(
    scratch,
    ["checkout", "--quiet", "--detach", options.repositoryHead],
    limits,
  );
  return !checkedOut.timedOut && checkedOut.exitCode === 0;
}

function runGateAtHead(
  scratch: string,
  written: ReadonlyMap<string, Stats>,
  options: PredatedGateProbeOptions,
): PredatedGateProbe {
  const run = runBunStep({
    worktree: scratch,
    args: GATE_SCRIPT_ARGS[options.gate],
    timeoutMilliseconds: options.timeoutMilliseconds,
    env: options.env,
  });
  const changed = plainFileIdentityChange(scratch, written);
  if (changed !== undefined) {
    return {
      refused: `${changed} is no longer the regular file with one link that this check wrote at HEAD`,
    };
  }
  if (run.ok) return {};
  const problems = parseTemplateUpgradeGateRun({
    gate: options.gate,
    output: run.output,
    worktree: scratch,
    exitCode: run.exitCode,
    timedOut: run.timedOut,
    signalCode: run.signalCode,
  })?.map((entry) => entry.problem);
  return problems === undefined ? {} : { problems };
}

function probePredatedGateProblems(
  options: PredatedGateProbeOptions,
): PredatedGateProbe {
  const modulesPath = join(options.worktree, "node_modules");
  if (!existsSync(modulesPath)) return {};
  const scratchParent = mkdtempSync(
    join(tmpdir(), "template-upgrade-gate-verify-"),
  );
  const scratch = join(scratchParent, "repo");
  try {
    if (!checkOutHead(scratchParent, scratch, options)) return {};
    symlinkSync(modulesPath, join(scratch, "node_modules"));
    const written = copyGateFilesToScratch(
      scratch,
      options.worktree,
      options.gate,
      options.gateFiles,
    );
    if ("refused" in written) return written;
    return runGateAtHead(scratch, written, options);
  } finally {
    rmSync(scratchParent, { force: true, recursive: true });
  }
}

async function createTemplateUpgradeCheckFailureRun(options: {
  readonly inputs: TemplateUpgradeInputs;
  readonly branch: string;
  readonly worktree: string;
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly rows: readonly TemplateUpgradeRow[];
  readonly dependencyChanges: readonly PackageDependencyChange[];
  readonly templateCopyChanges: readonly TemplateUpgradeCopyChange[];
  readonly addedFallowIgnorePatterns?: readonly string[];
  readonly failedStep: TemplateUpgradeStepCommand;
  readonly steps: readonly TemplateUpgradeApplyStep[];
  readonly stepResult: Pick<
    TemplateUpgradeBunResult,
    "output" | "exitCode" | "timedOut" | "signalCode"
  >;
  readonly env: ProcessEnvMap;
  readonly timeoutMilliseconds: number;
  readonly beforePackage?: string | undefined;
  readonly afterPackage?: string | undefined;
}): Promise<TemplateUpgradeApplyRun> {
  const {
    stepResult,
    env,
    timeoutMilliseconds,
    beforePackage,
    afterPackage,
    ...shared
  } = options;
  let gateResult: TemplateUpgradeGateResult | undefined;
  let refusal: string | undefined;
  if (shared.failedStep === "bun run check") {
    const matched = await matchTemplateUpgradeGateFailureAsync({
      rows: shared.rows,
      dependencyChanges: shared.dependencyChanges,
      checkCommandOutput: stepResult.output,
      worktree: shared.worktree,
      exitCode: stepResult.exitCode,
      timedOut: stepResult.timedOut,
      signalCode: stepResult.signalCode,
      beforePackage,
      afterPackage,
    });
    if (matched !== undefined) {
      const probe = probePredatedGateProblems({
        repository: shared.inputs.repository,
        repositoryHead: shared.inputs.repositoryHead,
        worktree: shared.worktree,
        gate: matched.gate,
        gateFiles: matched.gateFiles,
        env,
        timeoutMilliseconds,
      });
      if ("refused" in probe) refusal = probe.refused;
      else
        gateResult = classifyTemplateUpgradeGateMatch(
          matched,
          shared.worktree,
          probe.problems,
        );
    }
  }
  if (gateResult !== undefined) {
    return createTemplateUpgradeApplyRun({
      exitCode: 6,
      status: "gate-adoption-required",
      ...shared,
      checkCommandOutput: stepResult.output,
      gate: gateResult.gate,
      gateFiles: gateResult.gateFiles,
      gateProblems: gateResult.problems,
      gateRepair: gateResult.repair,
      ...(gateResult.diagnosticPath === undefined
        ? {}
        : { gateDiagnosticPath: gateResult.diagnosticPath }),
    });
  }
  return createTemplateUpgradeApplyRun({
    exitCode: 1,
    status: "check-failed",
    ...shared,
    checkCommandOutput:
      refusal === undefined
        ? stepResult.output
        : `${stepResult.output.trimEnd()}\nThe gate was not checked against HEAD, so these problems are not shown to predate the upgrade: ${refusal}.`,
  });
}

function runPushFallowAuditStep(
  worktree: string,
  base: string,
  checkLimit: CheckLimitInputs,
  env: ProcessEnvMap,
  addedFallowIgnorePatterns: readonly string[] = [],
):
  | { readonly ok: true; readonly step: TemplateUpgradeApplyStep }
  | { readonly ok: false; readonly result: TemplateUpgradeBunResult } {
  const fallow = join(worktree, FALLOW_BIN);
  if (!existsSync(fallow)) {
    return {
      ok: true,
      step: createTemplateUpgradeApplyStep(
        FALLOW_AUDIT_STEP,
        false,
        "skipped",
        `${FALLOW_BIN} not found`,
      ),
    };
  }
  const hasAddedIgnorePatterns = addedFallowIgnorePatterns.length > 0;
  const result = runWorktreeStep({
    worktree,
    command: [
      fallow,
      "audit",
      "--base",
      base,
      "--quiet",
      ...(hasAddedIgnorePatterns ? ["--format", "json"] : []),
    ],
    label: FALLOW_AUDIT_STEP,
    timeoutMilliseconds: checkLimit.checkLimitSeconds * 1000,
    timeoutMessage: checkTimeoutMessage(FALLOW_AUDIT_STEP, checkLimit),
    env,
  });
  if (
    !result.ok &&
    hasAddedIgnorePatterns &&
    onlyTemplateAddedIgnorePatternFindings(
      result.output,
      new Set(addedFallowIgnorePatterns),
    )
  ) {
    return {
      ok: true,
      step: createTemplateUpgradeApplyStep(FALLOW_AUDIT_STEP, true, "passed"),
    };
  }
  if (!result.ok) return { ok: false, result };
  return {
    ok: true,
    step: createTemplateUpgradeApplyStep(FALLOW_AUDIT_STEP, true, "passed"),
  };
}

function runStaleRecheck(
  runCheck: () => TemplateUpgradeBunResult,
  stepsBeforeCheck: readonly TemplateUpgradeApplyStep[],
  passedCheck: TemplateUpgradeApplyStep,
) {
  const recheck = runCheck();
  if (!recheck.ok) {
    return {
      ok: false as const,
      failedStep: "bun run check" as const,
      steps: [
        ...stepsBeforeCheck,
        createTemplateUpgradeApplyStep("bun run check", true, "failed"),
      ],
      stepResult: recheck,
    };
  }
  return {
    ok: true as const,
    steps: [...stepsBeforeCheck, passedCheck],
  };
}

function runCheckAndRepairSteps(options: {
  readonly worktree: string;
  readonly checkEnv: ProcessEnvMap;
  readonly checkLimit: CheckLimitInputs;
  readonly checkTimeoutMilliseconds: number;
  readonly recordedBeforeRepair: boolean;
  readonly recordedHitsRequest: ReturnType<typeof recordedHitsRequestFor>;
  readonly priorSteps: readonly TemplateUpgradeApplyStep[];
}):
  | { readonly ok: true; readonly steps: readonly TemplateUpgradeApplyStep[] }
  | {
      readonly ok: false;
      readonly failedStep: TemplateUpgradeApplyStep["command"];
      readonly steps: readonly TemplateUpgradeApplyStep[];
      readonly stepResult: TemplateUpgradeBunResult;
    } {
  const runCheck = () =>
    runBunStep({
      worktree: options.worktree,
      args: ["run", "check"],
      timeoutMilliseconds: options.checkTimeoutMilliseconds,
      timeoutMessage: checkTimeoutMessage("bun run check", options.checkLimit),
      env: options.checkEnv,
    });
  const check = runCheck();
  const staleAfterMove =
    !check.ok &&
    options.recordedBeforeRepair &&
    isStaleRecordedHitWeedFailure(check.output);
  if (!check.ok && !staleAfterMove) {
    return {
      ok: false,
      failedStep: "bun run check",
      steps: [
        ...options.priorSteps,
        createTemplateUpgradeApplyStep("bun run check", true, "failed"),
      ],
      stepResult: check,
    };
  }
  const recordedAfterRepair = options.recordedBeforeRepair
    ? runRecordedHitsRepairStep(
        options.recordedHitsRequest,
        options.checkTimeoutMilliseconds,
        checkTimeoutMessage(RECORDED_HITS_STEP, options.checkLimit),
      )
    : { ok: true as const, steps: [] };
  const passedCheck = createTemplateUpgradeApplyStep(
    "bun run check",
    true,
    "passed",
  );
  if (!recordedAfterRepair.ok) {
    return {
      ok: false,
      failedStep: RECORDED_HITS_STEP,
      steps: [
        ...options.priorSteps,
        ...(staleAfterMove ? [] : [passedCheck]),
        ...recordedAfterRepair.steps,
      ],
      stepResult: {
        ok: false,
        output: recordedAfterRepair.output,
        exitCode: 1,
        timedOut: false,
        signalCode: null,
      },
    };
  }
  if (staleAfterMove) {
    return runStaleRecheck(
      runCheck,
      [...options.priorSteps, ...recordedAfterRepair.steps],
      passedCheck,
    );
  }
  return {
    ok: true,
    steps: [...options.priorSteps, passedCheck, ...recordedAfterRepair.steps],
  };
}

export async function runTemplateUpgradeCheckSteps(options: {
  readonly inputs: TemplateUpgradeInputs;
  readonly branch: string;
  readonly worktree: string;
  readonly changesets: readonly TemplateChangesetEntry[];
  readonly rows: readonly TemplateUpgradeRow[];
  readonly dependencyChanges: readonly PackageDependencyChange[];
  readonly templateCopyChanges: readonly TemplateUpgradeCopyChange[];
  readonly addedFallowIgnorePatterns?: readonly string[];
  readonly beforePackage: string | undefined;
  readonly afterPackage: string | undefined;
  readonly newLockfileText?: string | undefined;
  readonly keyMergedPaths: readonly string[];
  readonly env: ProcessEnvMap;
  readonly addChangeset: () => Promise<void>;
}): Promise<
  | { readonly ok: true; readonly steps: readonly TemplateUpgradeApplyStep[] }
  | { readonly ok: false; readonly run: TemplateUpgradeApplyRun }
> {
  const checkTimeoutMilliseconds = options.inputs.checkLimitSeconds * 1000;
  const failWith = async (
    failedStep: TemplateUpgradeApplyStep["command"],
    steps: readonly TemplateUpgradeApplyStep[],
    stepResult: TemplateUpgradeBunResult,
  ) => ({
    ok: false as const,
    run: await createTemplateUpgradeCheckFailureRun({
      ...options,
      failedStep,
      steps: Object.freeze(steps),
      stepResult,
      timeoutMilliseconds: checkTimeoutMilliseconds,
    }),
  });
  const install = runBunStep({
    worktree: options.worktree,
    args: bunInstallArgs(
      options.worktree,
      options.dependencyChanges,
      options.newLockfileText,
    ),
    timeoutMilliseconds: INSTALL_TIMEOUT_MS,
    env: options.env,
  });
  if (!install.ok) {
    return failWith(
      "bun install",
      [
        createTemplateUpgradeApplyStep("bun install", true, "failed"),
        ...skipJsonFormatSteps(options.keyMergedPaths, "bun install failed"),
        createTemplateUpgradeApplyStep(
          "bun run check",
          false,
          "skipped",
          "bun install failed",
        ),
      ],
      install,
    );
  }
  const formatted = runJsonFormatStep(
    options.worktree,
    options.keyMergedPaths,
    options.env,
  );
  if (!formatted.ok) {
    return failWith(
      JSON_FORMAT_STEP,
      [
        createTemplateUpgradeApplyStep("bun install", true, "passed"),
        createTemplateUpgradeApplyStep(JSON_FORMAT_STEP, true, "failed"),
        createTemplateUpgradeApplyStep(
          "bun run check",
          false,
          "skipped",
          `${JSON_FORMAT_STEP} failed`,
        ),
      ],
      formatted.result,
    );
  }
  const installed = [
    createTemplateUpgradeApplyStep("bun install", true, "passed"),
    ...formatted.steps,
  ];
  const recordedHitsRequest = recordedHitsRequestFor(
    options.worktree,
    options.inputs,
    options.env,
    { rows: options.rows, dependencyChanges: options.dependencyChanges },
  );
  const recordedBeforeRepair =
    recordedHitsRecordedBeforeRepair(recordedHitsRequest);
  const recorded = runRecordedHitsStep(
    recordedHitsRequest,
    checkTimeoutMilliseconds,
    checkTimeoutMessage(RECORDED_HITS_STEP, options.inputs),
  );
  if (!recorded.ok) {
    return failWith(RECORDED_HITS_STEP, [...installed, ...recorded.steps], {
      ok: false,
      output: recorded.output,
      exitCode: 1,
      timedOut: false,
      signalCode: null,
    });
  }
  const addedIgnorePatterns = options.addedFallowIgnorePatterns ?? [];
  const checkEnv: ProcessEnvMap =
    addedIgnorePatterns.length > 0
      ? {
          ...options.env,
          TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS:
            JSON.stringify(addedIgnorePatterns),
        }
      : options.env;
  await options.addChangeset();
  const checkAndRepair = runCheckAndRepairSteps({
    worktree: options.worktree,
    checkEnv,
    checkLimit: options.inputs,
    checkTimeoutMilliseconds,
    recordedBeforeRepair,
    recordedHitsRequest,
    priorSteps: [...installed, ...recorded.steps],
  });
  if (!checkAndRepair.ok) {
    return failWith(
      checkAndRepair.failedStep,
      checkAndRepair.steps,
      checkAndRepair.stepResult,
    );
  }
  const recordedSteps = checkAndRepair.steps;
  const audit = runPushFallowAuditStep(
    options.worktree,
    options.inputs.repositoryHead,
    options.inputs,
    options.env,
    addedIgnorePatterns,
  );
  if (!audit.ok) {
    return failWith(
      FALLOW_AUDIT_STEP,
      [
        ...recordedSteps,
        createTemplateUpgradeApplyStep(FALLOW_AUDIT_STEP, true, "failed"),
      ],
      audit.result,
    );
  }
  return { ok: true, steps: Object.freeze([...recordedSteps, audit.step]) };
}
