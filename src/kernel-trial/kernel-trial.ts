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
import type { TrialActive } from "../shared/stop-signals.ts";
import { classifyTrialError, type TrialRefusalCause } from "./refusal.ts";

const passed: unique symbol = Symbol("a passed kernel trial");

export type TrialPassed = {
  readonly [passed]: true;
  readonly kernel: KernelSeam;
  readonly lockfile: Uint8Array;
};

export type TrialRecord = Pick<TrialPassed, "kernel" | "lockfile">;

const made = new WeakMap<TrialPassed, TrialRecord>();

export function trialRecordOf(trial: TrialPassed): TrialRecord {
  const found = made.get(trial);
  if (found === undefined)
    throw new TrialRefusal(
      "That record of a passed kernel trial was not made by the kernel trial.",
    );
  return { kernel: found.kernel, lockfile: found.lockfile.slice() };
}

function recordOf(kernel: KernelSeam, bytes: Uint8Array): TrialPassed {
  const seam = Object.freeze({ ...kernel });
  const kept = bytes.slice();
  const record = Object.freeze({
    [passed]: true as const,
    kernel: seam,
    get lockfile() {
      return kept.slice();
    },
  });
  made.set(record, { kernel: seam, lockfile: kept });
  return record;
}

const installMilliseconds = 120_000;
const checkMilliseconds = 240_000;
const stopGraceMilliseconds = 200;
export const trialMilliseconds = 2 * installMilliseconds + checkMilliseconds;

const repair =
  "Correct the kernel commit, or the template files the trial copies, until that step passes, then run the kernel trial again. The pin does not move until it passes.";

const stopRepair =
  "Nothing was written, and nothing is wrong with the kernel commit. Run the kernel trial, or the pin move, again when it can run to its end.";

export const trialRefusalCodes = ["trial_failed", "trial_stopped"] as const;

export type TrialRefusalCode = (typeof trialRefusalCodes)[number];

export class TrialRefusal extends Error {
  readonly code: TrialRefusalCode;
  constructor(cause: string, code: TrialRefusalCode = "trial_failed") {
    super(`${cause} Repair: ${code === "trial_stopped" ? stopRepair : repair}`);
    this.code = code;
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

const exactVersion = /^(?:npm:(.+)@)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

function stringRecord(value: unknown): Readonly<Record<string, string>> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

function exactChildDependencies(
  entry: unknown,
): readonly (readonly [string, string])[] {
  if (!Array.isArray(entry)) return [];
  const meta: unknown = entry[2];
  if (typeof meta !== "object" || meta === null) return [];
  const deps = stringRecord(Reflect.get(meta, "dependencies"));
  const optional = stringRecord(Reflect.get(meta, "optionalDependencies"));
  return [...Object.entries(deps), ...Object.entries(optional)];
}

function readLockedPackagesFromPaths(
  candidates: readonly string[],
): object | undefined {
  const lockfilePath = candidates.find((candidate) => existsSync(candidate));
  if (lockfilePath === undefined) return undefined;
  const parsed: unknown = Bun.JSONC.parse(readFileSync(lockfilePath, "utf8"));
  const packages: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "packages")
      : undefined;
  return typeof packages === "object" && packages !== null
    ? packages
    : undefined;
}

function readInstalledPackageDeps(
  nodeModulesDirs: readonly string[],
  name: string,
): readonly (readonly [string, string])[] {
  for (const dir of nodeModulesDirs) {
    const manifestPath = join(dir, name, "package.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof parsed !== "object" || parsed === null) continue;
      const deps = stringRecord(Reflect.get(parsed, "dependencies"));
      const optional = stringRecord(
        Reflect.get(parsed, "optionalDependencies"),
      );
      return [...Object.entries(deps), ...Object.entries(optional)];
    } catch {
      continue;
    }
  }
  return [];
}

function collectExactPinnedNames(
  direct: Readonly<Record<string, string>>,
  lockedPackages: object | undefined,
  nodeModulesDirs: readonly string[] = [],
): string[] {
  const visited = new Set<string>();
  const exempt = new Set<string>();
  const queue: string[] = [];
  const enqueueExact = (name: string, spec: string) => {
    if (name === "" || name === "agent-cli-kernel") return;
    const matched = exactVersion.exec(spec);
    if (matched === null) return;
    const packageName = matched[1] ?? name;
    exempt.add(packageName);
    if (!visited.has(name)) {
      visited.add(name);
      queue.push(name);
    }
  };
  for (const [name, spec] of Object.entries(direct)) enqueueExact(name, spec);
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    const fromLock =
      lockedPackages !== undefined && Object.hasOwn(lockedPackages, current)
        ? exactChildDependencies(Reflect.get(lockedPackages, current))
        : [];
    const children =
      fromLock.length > 0
        ? fromLock
        : readInstalledPackageDeps(nodeModulesDirs, current);
    for (const [child, spec] of children) enqueueExact(child, spec);
  }
  return [...exempt].sort();
}

export function exactPinnedInstallArgs(
  folder: string,
  extraArgs: readonly string[] = [],
  fallbackLockfileDirs: readonly string[] = [],
): string[] {
  const manifestPath = join(folder, "package.json");
  if (!existsSync(manifestPath)) return ["install", ...extraArgs];
  try {
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest !== "object" || manifest === null)
      return ["install", ...extraArgs];
    const direct = {
      ...stringRecord(Reflect.get(manifest, "dependencies")),
      ...stringRecord(Reflect.get(manifest, "devDependencies")),
    };
    const lockfilePaths = [
      join(folder, "bun.lock"),
      ...fallbackLockfileDirs.map((dir) => join(dir, "bun.lock")),
    ];
    const nodeModulesDirs = [
      join(folder, "node_modules"),
      ...fallbackLockfileDirs.map((dir) => join(dir, "node_modules")),
      join(import.meta.dir, "../../node_modules"),
    ];
    const names = collectExactPinnedNames(
      direct,
      readLockedPackagesFromPaths(lockfilePaths),
      nodeModulesDirs,
    );
    return names.length === 0
      ? ["install", ...extraArgs]
      : [
          "install",
          ...extraArgs,
          `--minimum-release-age-excludes=${names.join(",")}`,
        ];
  } catch {
    return ["install", ...extraArgs];
  }
}

export function kernelTrialInstallArgs(): string[] {
  return exactPinnedInstallArgs(
    join(import.meta.dir, "../../generated-repository/settings"),
    [],
    [
      join(import.meta.dir, "../../generated-repository"),
      join(import.meta.dir, "../.."),
    ],
  );
}

export async function kernelTrial(trial: KernelTrial): Promise<TrialPassed> {
  const { folder, declarationPath, kernelFrom, active = {} } = trial;
  const { repository, commit } = trial.kernel;
  const kernel = Object.freeze({ repository, commit });
  const render = async (name: string, lockfile: "none" | Uint8Array) => {
    const { destination } = await bootstrapWithKernel({
      destination: join(folder, name),
      name: "kernel-trial",
      sourcePacket: "/kernel-trial",
      kernel,
      declarationPath: declarationPath ?? kernelDeclarationPath,
      kernelFrom: kernelFrom ?? "remote",
      lockfile,
    });
    return destination;
  };
  const first = await render("first", "none");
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
  const lockfile = new Uint8Array(readFileSync(made));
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
    ["add", "--", ...paths],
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
  return recordOf(kernel, lockfile);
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
