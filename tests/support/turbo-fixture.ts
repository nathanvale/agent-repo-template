import { afterAll, beforeAll } from "bun:test";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./bootstrap-cli-fixture.ts";
import { git } from "./git-fixture.ts";
import { processWatchdog } from "./process.ts";
import { testFolder } from "./test-folder.ts";
import { toolEnv } from "./tool-env.ts";

const turboMilliseconds = 120_000;
const turboBin = join(ROOT, "node_modules", ".bin", "turbo");
const summaryLine = /Summary:\s+(\S+\.json)/;

export type RepositoryCopy = {
  readonly folder: string;
  readonly root: string;
  readonly baseline: string;
};

export type ProcessOutcome = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type TaskRow = {
  readonly taskId: string;
  readonly hash: string;
  readonly cacheStatus: string;
  readonly noOp: boolean;
  readonly exitCode: number | undefined;
};

export type TaskRows = ReadonlyMap<string, TaskRow>;

export type Environment = Readonly<Record<string, string | undefined>>;

function trackedFiles(): string[] {
  return git(ROOT, "ls-files", "-co", "--exclude-standard", "-z")
    .split("\0")
    .filter(
      (path) =>
        path !== "" &&
        lstatSync(join(ROOT, path), { throwIfNoEntry: false }) !== undefined,
    );
}

function copyEntry(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  if (lstatSync(from).isSymbolicLink()) symlinkSync(readlinkSync(from), to);
  else copyFileSync(from, to);
}

export function commitEverything(root: string, message: string): string {
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--no-verify", "-m", message);
  return git(root, "rev-parse", "HEAD");
}

export function linkInstalledPackages(root: string): void {
  const modules = join(root, "node_modules");
  mkdirSync(modules, { recursive: true });
  for (const name of readdirSync(join(ROOT, "node_modules")))
    symlinkSync(join(ROOT, "node_modules", name), join(modules, name));
}

export function templateCopy(prefix: string): RepositoryCopy {
  const folder = testFolder(prefix);
  const root = join(folder, "repository");
  for (const path of trackedFiles())
    copyEntry(join(ROOT, path), join(root, path));
  git(root, "init", "--quiet", "--initial-branch=main");
  writeFileSync(
    join(root, ".git", "info", "exclude"),
    "node_modules\n.turbo\n",
  );
  const baseline = commitEverything(root, "baseline");
  linkInstalledPackages(root);
  return { folder, root, baseline };
}

export function copyForSuite(prefix: string): () => RepositoryCopy {
  let copy: RepositoryCopy | undefined;
  beforeAll(() => {
    copy = templateCopy(prefix);
  }, processWatchdog(1));
  afterAll(() => {
    if (copy !== undefined)
      rmSync(copy.folder, { recursive: true, force: true });
  });
  return () => {
    if (copy === undefined)
      throw new Error(`The ${prefix} repository copy was not made.`);
    return copy;
  };
}

export function jsonObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

export function rewriteJson(
  root: string,
  path: string,
  change: (value: Record<string, unknown>) => Record<string, unknown>,
): void {
  const file = join(root, path);
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(
    file,
    `${JSON.stringify(change(jsonObject(parsed)), null, 2)}\n`,
  );
}

export function addScript(root: string, name: string, command: string): void {
  rewriteJson(root, "package.json", (value) => ({
    ...value,
    scripts: { ...jsonObject(value.scripts), [name]: command },
  }));
}

function environmentWith(extra: Environment): Record<string, string> {
  const merged = toolEnv();
  for (const [name, value] of Object.entries(extra))
    if (value === undefined) Reflect.deleteProperty(merged, name);
    else merged[name] = value;
  return merged;
}

export function turbo(
  root: string,
  args: readonly string[],
  env: Environment = {},
): ProcessOutcome {
  const child = Bun.spawnSync([turboBin, ...args], {
    cwd: root,
    env: environmentWith(env),
    stdout: "pipe",
    stderr: "pipe",
    timeout: turboMilliseconds,
    killSignal: "SIGKILL",
  });
  if (child.exitedDueToTimeout)
    throw new Error(
      `turbo ${args.join(" ")} did not exit within ${turboMilliseconds} ms in ${root}.`,
    );
  return {
    exitCode: child.exitCode ?? 1,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

function taskRows(report: unknown, source: string): TaskRows {
  const tasks = field(report, "tasks");
  if (!Array.isArray(tasks)) throw new Error(`${source} holds no tasks array.`);
  return new Map(
    tasks.map((task: unknown) => {
      const taskId = String(field(task, "taskId"));
      const rawExit = field(field(task, "execution"), "exitCode");
      return [
        taskId,
        {
          taskId,
          hash: String(field(task, "hash")),
          cacheStatus: String(field(field(task, "cache"), "status")),
          noOp: field(task, "command") === "<NONEXISTENT>",
          exitCode: typeof rawExit === "number" ? rawExit : undefined,
        },
      ];
    }),
  );
}

export function dryRun(
  root: string,
  args: readonly string[],
  env: Environment = {},
): TaskRows {
  const outcome = turbo(root, ["run", ...args, "--dry=json"], env);
  if (outcome.exitCode !== 0)
    throw new Error(
      `turbo run ${args.join(" ")} --dry=json exited ${outcome.exitCode}: ${outcome.stderr}`,
    );
  return taskRows(JSON.parse(outcome.stdout), "turbo --dry=json output");
}

export function summarizedOutcome(
  root: string,
  args: readonly string[],
  env: Environment = {},
): { readonly outcome: ProcessOutcome; readonly tasks: TaskRows } {
  const outcome = turbo(
    root,
    ["run", ...args, "--summarize", "--output-logs=errors-only"],
    env,
  );
  const summary = summaryLine.exec(`${outcome.stdout}\n${outcome.stderr}`)?.[1];
  if (summary === undefined)
    throw new Error(
      `turbo run ${args.join(" ")} --summarize wrote no summary in ${root} (exit ${outcome.exitCode}): ${outcome.stdout}${outcome.stderr}`,
    );
  return {
    outcome,
    tasks: taskRows(JSON.parse(readFileSync(summary, "utf8")), summary),
  };
}

export function summarizedRun(
  root: string,
  args: readonly string[],
  env: Environment = {},
): { readonly outcome: ProcessOutcome; readonly tasks: TaskRows } {
  const result = summarizedOutcome(root, args, env);
  if (result.outcome.exitCode !== 0)
    throw new Error(
      `turbo run ${args.join(" ")} --summarize exited ${result.outcome.exitCode} in ${root}: ${result.outcome.stdout}${result.outcome.stderr}`,
    );
  return result;
}
