import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import {
  type Finished,
  startChild,
  streamErrorMessage,
} from "../../scripts/process-runner.ts";
import {
  publicSurfaceFile,
  readPublicSurface,
} from "../../scripts/public-surface.ts";
import { testRunFolderVariable } from "../../scripts/test-run.ts";
import { bootstrapWithKernel } from "../bootstrap/bootstrap.ts";
import { type KernelSeam, kernelDeclarationPath } from "../kernel/kernel.ts";
import { readKernelPin, siblingKernelPath } from "../pin/pin.ts";
import { type Layout, ONE_PACKAGE_LAYOUT } from "../shared/layout.ts";
import { OVERLAY_WORKSPACE_LAYOUT } from "../shared/recipe.ts";
import type { TrialActive } from "../shared/stop-signals.ts";
import {
  exactPinnedInstallArgs,
  kernelTrialInstallArgs,
} from "./install-arguments.ts";
import { classifyTrialError, type TrialRefusalCause } from "./refusal.ts";

export { exactPinnedInstallArgs, kernelTrialInstallArgs };

const passed: unique symbol = Symbol("a passed kernel trial");

export type TrialPassed = {
  readonly [passed]: true;
  readonly kernel: KernelSeam;
  readonly lockfile: Uint8Array;
  readonly workspaceLockfile: Uint8Array;
};

export type TrialRecord = Pick<
  TrialPassed,
  "kernel" | "lockfile" | "workspaceLockfile"
>;

const made = new WeakMap<TrialPassed, TrialRecord>();

export function trialRecordOf(trial: TrialPassed): TrialRecord {
  const found = made.get(trial);
  if (found === undefined)
    throw new TrialRefusal(
      "That record of a passed kernel trial was not made by the kernel trial.",
    );
  return {
    kernel: found.kernel,
    lockfile: found.lockfile.slice(),
    workspaceLockfile: found.workspaceLockfile.slice(),
  };
}

function recordOf(
  kernel: KernelSeam,
  lockfiles: Omit<TrialRecord, "kernel">,
): TrialPassed {
  const seam = Object.freeze({ ...kernel });
  const kept = lockfiles.lockfile.slice();
  const workspaceKept = lockfiles.workspaceLockfile.slice();
  const record = Object.freeze({
    [passed]: true as const,
    kernel: seam,
    get lockfile() {
      return kept.slice();
    },
    get workspaceLockfile() {
      return workspaceKept.slice();
    },
  });
  made.set(record, {
    kernel: seam,
    lockfile: kept,
    workspaceLockfile: workspaceKept,
  });
  return record;
}

const installMilliseconds = 120_000;
const checkMilliseconds = 240_000;
const stopGraceMilliseconds = 200;
export const trialMilliseconds = 4 * installMilliseconds + checkMilliseconds;

const repair =
  "Correct the kernel commit, or the template files the trial copies, until that step passes, then run the kernel trial again. The pin does not move until it passes.";

const stopRepair =
  "Nothing was written, and nothing is wrong with the kernel commit. Run the kernel trial, or the pin move, again when it can run to its end.";

export const trialRefusalCodes = ["trial_failed", "trial_stopped"] as const;

export type TrialRefusalCode = (typeof trialRefusalCodes)[number];

export class TrialRefusal extends Error {
  readonly code: TrialRefusalCode;
  readonly timedOut: boolean;
  constructor(
    cause: string,
    code: TrialRefusalCode = "trial_failed",
    options: { readonly timedOut?: boolean } = {},
  ) {
    super(`${cause} Repair: ${code === "trial_stopped" ? stopRepair : repair}`);
    this.code = code;
    this.timedOut = options.timedOut ?? false;
  }
}

export type KernelTrial = {
  readonly kernel: KernelSeam;
  readonly folder: string;
  readonly declarationPath?: string;
  readonly kernelFrom?: "remote" | "clone";
  readonly active?: TrialActive;
};

const testLines = 30;
const failingLines = 120;

function failingTests(lines: readonly string[]): string[][] {
  const tests: string[][] = [];
  let test: string[] | undefined;
  for (const line of lines) {
    if (test === undefined && line.startsWith("error:")) test = [];
    test?.push(line);
    if (test !== undefined && line.startsWith("(fail) ")) {
      tests.push(test);
      test = undefined;
    }
  }
  return tests;
}

function shortened(test: readonly string[]): readonly string[] {
  if (test.length <= testLines) return test;
  const kept = testLines - 2;
  return [
    ...test.slice(0, kept),
    `(${test.length - kept - 1} more lines of this failing test left out)`,
    test.at(-1) ?? "",
  ];
}

function shownOutput(output: string): string {
  const lines = output
    .trimEnd()
    .split("\n")
    .map((line) => line.replace(/^(?:build|test): /, ""));
  const shown: string[] = [];
  const tests = failingTests(lines);
  for (const [index, test] of tests.entries()) {
    const kept = shortened(test);
    if (shown.length + kept.length > failingLines) {
      shown.push(`(${tests.length - index} more failing tests left out)`);
      break;
    }
    shown.push(...kept);
  }
  const last = `Its last lines:\n${lines.slice(-20).join("\n")}`;
  return shown.length === 0
    ? last
    : `Its failing tests:\n${shown.join("\n")}\n${last}`;
}

function stopOf(active: TrialActive): string | undefined {
  return active.stoppedBy;
}

function stepEnv(
  runTemp: string,
): Readonly<Record<string, string | undefined>> {
  const base = gitEnvironment(process.env);
  return {
    ...base,
    PATH: (base.PATH ?? "")
      .split(delimiter)
      .filter(
        (entry) =>
          basename(entry) !== ".bin" ||
          basename(dirname(entry)) !== "node_modules",
      )
      .join(delimiter),
    STATE_TEST_DIR: runTemp,
    TMP: runTemp,
    TEMP: runTemp,
    TMPDIR: runTemp,
    [testRunFolderVariable]: runTemp,
  };
}

function assertTrialStepOutcome(
  run: Finished,
  name: string,
  folder: string,
  limitMilliseconds: number,
): void {
  switch (run.kind) {
    case "exited":
      if (run.timedOut || run.exitCode !== 0)
        throw new TrialRefusal(
          `The kernel trial's ${name} in ${folder} ${run.timedOut ? `did not finish within ${limitMilliseconds} ms` : `exited ${run.exitCode}`}. ${shownOutput(run.stdout + run.stderr)}\n`,
          "trial_failed",
          { timedOut: run.timedOut },
        );
      return;
    case "stream-error":
      throw new TrialRefusal(
        `The kernel trial's ${name} in ${folder} ${streamErrorMessage(run)}. ${shownOutput(run.stdout + run.stderr)}\n`,
      );
    default: {
      const unhandled: never = run;
      throw new Error(`Unhandled child outcome: ${String(unhandled)}`);
    }
  }
}

export async function trialStep(
  folder: string,
  name: string,
  args: readonly string[],
  limitMilliseconds: number,
  active: TrialActive = {},
  executable = process.execPath,
): Promise<void> {
  if (active.stoppedBy !== undefined)
    throw new TrialRefusal(
      `The kernel trial was stopped by ${active.stoppedBy} before its ${name} in ${folder}.`,
      "trial_stopped",
    );
  const existingRunFolder = process.env[testRunFolderVariable];
  const ownedTemp =
    existingRunFolder && existingRunFolder !== ""
      ? undefined
      : mkdtempSync(
          join(
            process.env.STATE_TEST_DIR || process.env.TMPDIR || tmpdir(),
            "kernel-trial-run-",
          ),
        );
  const runTemp = ownedTemp ?? existingRunFolder ?? tmpdir();
  try {
    const child = startChild([executable, ...args], {
      cwd: folder,
      env: stepEnv(runTemp),
      limitMilliseconds,
      graceMilliseconds: stopGraceMilliseconds,
    });
    active.stop = child.stop;
    const run = await child.finished.finally(() => {
      active.stop = undefined;
    });
    const stoppedBy = stopOf(active);
    if (stoppedBy !== undefined)
      throw new TrialRefusal(
        `The kernel trial's ${name} in ${folder} was stopped by ${stoppedBy}.`,
        "trial_stopped",
      );
    assertTrialStepOutcome(run, name, folder, limitMilliseconds);
  } finally {
    if (ownedTemp !== undefined)
      rmSync(ownedTemp, { recursive: true, force: true });
  }
}

export async function kernelTrial(trial: KernelTrial): Promise<TrialPassed> {
  const { folder, declarationPath, kernelFrom, active = {} } = trial;
  const { repository, commit } = trial.kernel;
  const kernel = Object.freeze({ repository, commit });
  const render = async (
    name: string,
    lockfile: "none" | Uint8Array,
    layout: Layout = ONE_PACKAGE_LAYOUT,
  ) => {
    const { destination } = await bootstrapWithKernel({
      destination: join(folder, name),
      name: "kernel-trial",
      sourcePacket: "/kernel-trial",
      kernel,
      declarationPath: declarationPath ?? kernelDeclarationPath,
      kernelFrom: kernelFrom ?? "remote",
      lockfile,
      layout,
    });
    return destination;
  };
  const installed = async (name: string, layout: Layout) => {
    const first = await render(name, "none", layout);
    await trialStep(
      first,
      "install",
      kernelTrialInstallArgs(),
      installMilliseconds,
      active,
    );
    const made = join(first, "bun.lock");
    if (!existsSync(made))
      throw new TrialRefusal(
        `The kernel trial's install in ${first} made no lockfile.`,
      );
    return new Uint8Array(readFileSync(made));
  };
  const lockfile = await installed("first", ONE_PACKAGE_LAYOUT);
  const second = await render("second", lockfile);
  const paths =
    readPublicSurface(readFileSync(join(second, publicSurfaceFile), "utf8"))
      .templatePaths ?? [];
  await trialStep(
    second,
    "git init",
    ["init", "--quiet"],
    4_000,
    active,
    "git",
  );
  await trialStep(
    second,
    "git add",
    ["add", "--", "AGENTS.md", ...paths],
    4_000,
    active,
    "git",
  );
  await trialStep(
    second,
    "frozen install",
    exactPinnedInstallArgs(second, ["--frozen-lockfile"]),
    installMilliseconds,
    active,
  );
  await trialStep(
    second,
    "check command",
    ["run", "check"],
    checkMilliseconds,
    active,
  );
  const workspaceLockfile = await installed(
    "workspace-first",
    OVERLAY_WORKSPACE_LAYOUT,
  );
  const workspace = await render(
    "workspace-second",
    workspaceLockfile,
    OVERLAY_WORKSPACE_LAYOUT,
  );
  await trialStep(
    workspace,
    "frozen install",
    exactPinnedInstallArgs(workspace, ["--frozen-lockfile"]),
    installMilliseconds,
    active,
  );
  return recordOf(kernel, { lockfile, workspaceLockfile });
}

export function resolveTrialKernel(
  root: string,
  named: string | undefined,
  commit: string,
): KernelSeam {
  const repository = named ?? siblingKernelPath(root, readKernelPin(root));
  return { repository, commit };
}

export async function withTrialFolder<Result>(
  run: (folder: string) => Promise<Result>,
): Promise<Result> {
  const folder = mkdtempSync(join(tmpdir(), "kernel-trial-"));
  try {
    return await run(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function classifyTrialRefusal(
  error: unknown,
):
  | { readonly causeCode: TrialRefusalCause; readonly message: string }
  | undefined {
  return classifyTrialError(
    error,
    (value): value is TrialRefusal => value instanceof TrialRefusal,
  );
}
