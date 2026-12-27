import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { bootstrapEntryPath } from "../src/shared/recipe.ts";
import { gitEnvironment } from "./git-environment.ts";
import { kernelPinRefusalText, resolveKernelPin } from "./kernel-pin.ts";
import { startChild, streamErrorMessage } from "./process-runner.ts";
import { strictUtf8Decoder as UTF8 } from "./strict-text.ts";

export const GIT_MS = 30_000;
const BOOTSTRAP_MS = 60_000;

export type EnvMap = Readonly<Record<string, string | undefined>>;

export type ProcessResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
};

const GIT_ENV = {
  GIT_AUTHOR_NAME: "Template Upgrade Gate",
  GIT_AUTHOR_EMAIL: "template-upgrade-gate@example.com",
  GIT_COMMITTER_NAME: "Template Upgrade Gate",
  GIT_COMMITTER_EMAIL: "template-upgrade-gate@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
} as const;

export function readUtf8Strict(filePath: string): string {
  return UTF8.decode(readFileSync(filePath));
}

export async function runProcess(
  argv: readonly string[],
  cwd: string,
  env: EnvMap,
  limitMilliseconds: number,
): Promise<ProcessResult> {
  const child = startChild(argv, {
    cwd,
    env,
    ownGroup: true,
    limitMilliseconds,
    graceMilliseconds: 0,
  });
  const finished = await child.finished;
  switch (finished.kind) {
    case "exited":
      return {
        exitCode: finished.exitCode,
        stdout: finished.stdout,
        stderr: finished.stderr,
        timedOut: finished.timedOut,
      };
    case "stream-error":
      throw new Error(`${argv.join(" ")} ${streamErrorMessage(finished)}`, {
        cause: finished.error,
      });
    default: {
      const unhandled: never = finished;
      throw new Error(`Unhandled process outcome: ${String(unhandled)}`);
    }
  }
}

export function gateEnv(kernelRepository?: string): EnvMap {
  const base = gitEnvironment(process.env);
  return kernelRepository === undefined
    ? { ...base, ...GIT_ENV }
    : { ...base, ...GIT_ENV, KERNEL_REPOSITORY: kernelRepository };
}

// Platform: bun install runs the generated repository's prepare script, which
// sets core.hooksPath in the repository config, so only Git's environment
// config keeps hooks off for the original-Pin case, which checks the merge,
// not lint.
export function applyEnvHooksOffWhenMergeOnly(
  env: EnvMap,
  workDir: string,
  checkEnabled: boolean,
): EnvMap {
  if (checkEnabled) return env;
  const emptyHooksFolder = join(workDir, "merge-only-no-hooks");
  mkdirSync(emptyHooksFolder, { recursive: true });
  const count = Number(env.GIT_CONFIG_COUNT ?? "0");
  const index = Number.isInteger(count) && count > 0 ? count : 0;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: "core.hooksPath",
    [`GIT_CONFIG_VALUE_${index}`]: emptyHooksFolder,
  };
}

export async function runGit(
  cwd: string,
  args: readonly string[],
  env = gateEnv(),
): Promise<string> {
  const result = await runProcess(["git", ...args], cwd, env, GIT_MS);
  if (result.timedOut) throw new Error(`git ${args.join(" ")} timed out.`);
  if (result.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout.trim();
}

export async function isAncestor(
  root: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  const result = await runProcess(
    ["git", "merge-base", "--is-ancestor", ancestor, descendant],
    root,
    gateEnv(),
    GIT_MS,
  );
  if (result.timedOut) throw new Error("git merge-base timed out.");
  if (result.exitCode === 0) return true;
  if (result.exitCode === 1) return false;
  throw new Error(
    `git merge-base failed (${result.exitCode}): ${result.stderr.trim()}`,
  );
}

export async function revParse(
  root: string,
  revision: string,
): Promise<string | undefined> {
  const result = await runProcess(
    ["git", "rev-parse", "--verify", "--quiet", `${revision}^{commit}`],
    root,
    gateEnv(),
    GIT_MS,
  );
  if (result.timedOut) {
    throw new Error(`git rev-parse timed out for "${revision}".`);
  }
  if (result.exitCode === 0) return result.stdout.trim();
  if (result.exitCode === 1) return undefined;
  throw new Error(
    `git rev-parse failed (${result.exitCode}) for "${revision}": ${result.stderr.trim()}`,
  );
}

export async function firstParentOf(
  root: string,
  commit: string,
): Promise<string | undefined> {
  const line = await runGit(root, ["rev-list", "--parents", "-n", "1", commit]);
  const parts = line.split(" ").filter((entry) => entry !== "");
  if (parts[0] !== commit) {
    throw new Error(`git rev-list returned unexpected parents for ${commit}.`);
  }
  return parts[1];
}

export async function gitFileExists(
  repositoryDir: string,
  revision: string,
  filePath: string,
  env: EnvMap,
): Promise<boolean> {
  const output = await runGit(
    repositoryDir,
    ["ls-tree", "--name-only", "-z", revision, "--", filePath],
    env,
  );
  const entries = output.split("\0").filter((entry) => entry !== "");
  return entries.includes(filePath);
}

export function readPackageKernelPin(packageJsonText: string): string {
  const parsed: unknown = JSON.parse(packageJsonText);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      "package.json is not a JSON object. Repair: restore package.json to a JSON object with the kernel Pin, then run the upgrade gate again.",
    );
  }
  const resolved = resolveKernelPin(new Map(Object.entries(parsed)));
  if (resolved.status === "resolved") return resolved.commit;
  const { cause, repair } = kernelPinRefusalText(resolved);
  throw new Error(`${cause}. Repair: ${repair}.`);
}

export function alignRepositoryKernelPin(
  repositoryDir: string,
  oldPin: string,
  newPin: string,
): void {
  const packagePath = join(repositoryDir, "package.json");
  writeFileSync(
    packagePath,
    readUtf8Strict(packagePath).replaceAll(oldPin, newPin),
  );
  const skillsDir = join(repositoryDir, ".agents", "skills");
  if (!existsSync(skillsDir)) return;
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    const skillPath = join(skillsDir, entry.name, "SKILL.md");
    if (entry.isDirectory() && existsSync(skillPath)) {
      writeFileSync(
        skillPath,
        readUtf8Strict(skillPath).replaceAll(oldPin, newPin),
      );
    }
  }
}

export async function bootstrapAtCommit(
  workDir: string,
  root: string,
  baseCommit: string,
  name: string,
  sourcePacket: string,
  env: EnvMap,
): Promise<string> {
  const checkout = join(workDir, `template-${baseCommit.slice(0, 7)}`);
  await runGit(
    workDir,
    ["clone", "--quiet", "--shared", "--no-checkout", root, checkout],
    env,
  );
  await runGit(checkout, ["checkout", "--quiet", "--detach", baseCommit], env);
  const destination = join(workDir, name);
  const run = await runProcess(
    [
      process.execPath,
      "run",
      bootstrapEntryPath(checkout),
      "--destination",
      destination,
      "--source-packet",
      sourcePacket,
      "--name",
      name,
      "--json",
    ],
    checkout,
    env,
    BOOTSTRAP_MS,
  );
  if (run.timedOut || run.exitCode !== 0) {
    throw new Error(
      `Bootstrap failed at ${baseCommit.slice(0, 7)}: ${run.stderr.trim() || run.stdout.trim()}`,
    );
  }
  return destination;
}

export async function commitInitialRepository(
  repositoryDir: string,
  env: EnvMap,
): Promise<void> {
  await runGit(
    repositoryDir,
    ["init", "--quiet", "--initial-branch=main"],
    env,
  );
  await runGit(repositoryDir, ["add", "--all"], env);
  await runGit(
    repositoryDir,
    ["commit", "--quiet", "-m", "Initial bootstrap"],
    env,
  );
}

export async function assertRepositoryUntouched(
  repositoryDir: string,
  headBefore: string,
  worktreesBefore: string,
  targetCommit: string,
  label: string,
  env: EnvMap,
): Promise<void> {
  if ((await runGit(repositoryDir, ["rev-parse", "HEAD"], env)) !== headBefore)
    throw new Error(`Repository HEAD moved ${label}.`);
  const dirty = await runGit(repositoryDir, ["status", "--porcelain"], env);
  if (dirty !== "") throw new Error(`Working tree modified ${label}: ${dirty}`);
  const worktreesAfter = await runGit(
    repositoryDir,
    ["worktree", "list", "--porcelain"],
    env,
  );
  if (worktreesAfter !== worktreesBefore)
    throw new Error(`Worktree registrations changed ${label}.`);
  const targetWorktree = join(
    repositoryDir,
    ".worktrees",
    `template-upgrade-${targetCommit.slice(0, 7)}`,
  );
  const tempWorktree = join(
    repositoryDir,
    ".worktrees",
    "template-upgrade-tmp",
  );
  if (existsSync(targetWorktree))
    throw new Error(`Leftover worktree ${label}: ${targetWorktree}`);
  if (existsSync(tempWorktree))
    throw new Error(`Leftover temp worktree ${label}: ${tempWorktree}`);
}

export function linkGateNodeModules(
  sourceRoot: string,
  repositoryDir: string,
  checkEnabled: boolean,
): void {
  if (checkEnabled) {
    return;
  }
  const sourceModules = join(sourceRoot, "node_modules");
  if (!existsSync(sourceModules)) {
    return;
  }
  const targetModules = join(repositoryDir, "node_modules");
  mkdirSync(targetModules, { recursive: true });
  for (const entry of readdirSync(sourceModules)) {
    symlinkSync(join(sourceModules, entry), join(targetModules, entry));
  }
}

export function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

export async function verifyPublishedBranchCheck(
  workDir: string,
  repositoryDir: string,
  branch: string,
  env: EnvMap,
  stepLimit: number,
): Promise<void> {
  const verifyDir = join(workDir, "verify");
  await runGit(
    workDir,
    ["clone", "--quiet", "--branch", branch, repositoryDir, verifyDir],
    env,
  );
  const installRun = await runProcess(
    [process.execPath, "install", "--frozen-lockfile"],
    verifyDir,
    env,
    stepLimit,
  );
  check(
    !installRun.timedOut && installRun.exitCode === 0,
    `Independent bun install --frozen-lockfile failed on ${branch}: ${(installRun.stderr || installRun.stdout).slice(-400)}`,
  );
  const checkRun = await runProcess(
    [process.execPath, "run", "check"],
    verifyDir,
    env,
    stepLimit,
  );
  check(
    !checkRun.timedOut && checkRun.exitCode === 0,
    `Independent bun run check failed on ${branch}: ${(checkRun.stderr || checkRun.stdout).slice(-400)}`,
  );
}

export type UpgradeAnswer = {
  readonly status?: string;
  readonly branch?: string;
  readonly conflicts?: unknown;
  readonly pinMoveNotice?: string;
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly repair?: string;
  };
};

function recordOrUndefined(
  value: unknown,
): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function optionalString<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  if (typeof value === "string") result[key] = value;
  return result;
}

export function parseJsonObject(
  text: string,
  label: string,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${label} did not print valid JSON (${reason}): ${text.slice(0, 300)}`,
      { cause: error },
    );
  }
  const record = recordOrUndefined(parsed);
  if (record === undefined)
    throw new Error(
      `${label} did not print a JSON object: ${text.slice(0, 300)}`,
    );
  return record;
}

export function parseJsonAnswer(text: string, label: string): UpgradeAnswer {
  const record = parseJsonObject(text, label);
  const errorRecord = recordOrUndefined(record.error);
  return {
    ...optionalString("status", record.status),
    ...optionalString("branch", record.branch),
    ...(record.conflicts === undefined ? {} : { conflicts: record.conflicts }),
    ...optionalString("pinMoveNotice", record.pinMoveNotice),
    ...(errorRecord === undefined
      ? {}
      : {
          error: {
            ...optionalString("code", errorRecord.code),
            ...optionalString("message", errorRecord.message),
            ...optionalString("repair", errorRecord.repair),
          },
        }),
  };
}
