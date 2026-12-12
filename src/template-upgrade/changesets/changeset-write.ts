import { readdir, rename, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { CliError } from "../../shared/cli-error.ts";
import { parseGitTreeEntries } from "../../shared/git-identities.ts";
import { CHANGESET_FOLDER } from "../../shared/recipe.ts";
import { CONFLICT_MARKER } from "../workspace-packages.ts";
import {
  type IgnoredPackage,
  parseIgnoredPackages,
  readChangesetPackages,
} from "./changeset-packages.ts";
import {
  type AddedChangeset,
  addedChangesetsNamePackages,
  repositoryAddedChangesets,
  repositoryChangesetReadErrorCodes,
} from "./changesets.ts";
import {
  formatCommandPath,
  lstatIfPresent,
  type ProcessEnvMap,
  runGitCommand,
} from "../git.ts";
import {
  assertNotSymlinkPath,
  compareCodeUnits,
  readGitOutput,
  readTextIfFile,
  readWorktreePaths,
  resolveRefIfPresent,
  runBunStep,
} from "../worktree.ts";

const CHANGESET_PREFIX = `${CHANGESET_FOLDER}/`;
const CHANGESET_CONFIG_FILE = "config.json";
const DEFAULT_BASE_BRANCH = "main";
const CHANGESET_TIMEOUT_MS = 30_000;

export const repositoryChangesetPlanErrorCodes = [
  ...repositoryChangesetReadErrorCodes,
  "changeset_config_invalid",
  "changeset_package_missing",
  "symlink_ancestor",
  "unreadable_file",
  "worktree_status_failed",
] as const;

export const repositoryChangesetWriteErrorCodes = [
  ...repositoryChangesetPlanErrorCodes,
  "changeset_add_failed",
  "changeset_add_unexpected_files",
] as const;

export interface TemplateUpgradeChangesetPlan {
  readonly path: string;
  readonly level: "patch" | "none";
  readonly summary: string;
}

export interface TemplateUpgradeChangesetOptions {
  readonly repository: string;
  readonly worktree: string;
  readonly baseCommit: string;
  readonly targetCommit: string;
  readonly env: ProcessEnvMap;
}

export interface RepositoryChangesetOptions {
  readonly repository: string;
  readonly worktree: string;
  readonly fileName: string;
  readonly summary: string;
  readonly env: ProcessEnvMap;
  readonly changedPaths?: readonly string[];
}

interface ChangesetConfig {
  readonly baseBranch: string;
  readonly changedFilePatterns: readonly string[];
  readonly ignoredPackages: readonly IgnoredPackage[];
}

function stringEntries(raw: unknown): readonly string[] {
  return Array.isArray(raw)
    ? raw.filter(
        (entry): entry is string =>
          typeof entry === "string" && entry.trim() !== "",
      )
    : [];
}

function isCandidateChangesetName(name: string): boolean {
  return name.endsWith(".md") && !name.includes("/") && name !== "README.md";
}

const CONFLICTED_CONFIG: ChangesetConfig = {
  baseBranch: DEFAULT_BASE_BRANCH,
  changedFilePatterns: [],
  ignoredPackages: [],
};

function parseChangesetConfig(
  text: string,
  worktree: string,
  allowConflictFallback: boolean,
): ChangesetConfig {
  const configPath = `${CHANGESET_PREFIX}${CHANGESET_CONFIG_FILE}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (allowConflictFallback && CONFLICT_MARKER.test(text)) {
      return CONFLICTED_CONFIG;
    }
    throw new CliError(
      "changeset_config_invalid",
      `${configPath} in ${worktree} is not valid JSON`,
      `fix ${configPath} so it is a valid JSON object, then rerun`,
      1,
      false,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CliError(
      "changeset_config_invalid",
      `${configPath} in ${worktree} must be a JSON object`,
      `fix ${configPath} so it is a valid JSON object, then rerun`,
      1,
      false,
    );
  }
  const fields = new Map<string, unknown>(Object.entries(parsed));
  const rawBase = fields.get("baseBranch");
  const baseBranch =
    typeof rawBase === "string" && rawBase.trim() !== ""
      ? rawBase.trim()
      : DEFAULT_BASE_BRANCH;
  return {
    baseBranch,
    changedFilePatterns: stringEntries(fields.get("changedFilePatterns")),
    ignoredPackages: parseIgnoredPackages(
      fields.get("ignore"),
      `${configPath} in ${worktree}`,
    ),
  };
}

async function listWorktreeChangesetFiles(
  worktree: string,
): Promise<readonly string[]> {
  const folderPath = join(worktree, CHANGESET_FOLDER);
  await assertNotSymlinkPath(folderPath, CHANGESET_FOLDER);
  const stats = await lstatIfPresent(folderPath);
  if (stats === undefined || !stats.isDirectory()) {
    return [];
  }
  const entries = await readdir(folderPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (
      !entry.isSymbolicLink() &&
      entry.isFile() &&
      isCandidateChangesetName(entry.name)
    ) {
      files.push(entry.name);
    }
  }
  return files.sort(compareCodeUnits);
}

function listHeadChangesetPaths(
  worktree: string,
  env: ProcessEnvMap,
): ReadonlySet<string> {
  const result = runGitCommand(
    worktree,
    ["ls-tree", "-r", "-z", "--full-tree", "HEAD", "--", CHANGESET_FOLDER],
    { env },
  );
  if (result.timedOut || result.exitCode !== 0) {
    const detail = new TextDecoder("utf-8").decode(result.stderr).trim();
    throw new CliError(
      "changesets_unreadable",
      `cannot list ${CHANGESET_PREFIX} at HEAD in ${worktree}${detail === "" ? "" : `: ${detail}`}`,
      `inspect ${formatCommandPath(worktree)} with git ls-tree HEAD -- ${CHANGESET_FOLDER}, then rerun`,
      1,
      false,
    );
  }
  return new Set(parseGitTreeEntries(Buffer.from(result.stdout)).keys());
}

async function addedWorktreeChangesets(
  worktree: string,
  env: ProcessEnvMap,
): Promise<readonly AddedChangeset[]> {
  const headPaths = listHeadChangesetPaths(worktree, env);
  const added: AddedChangeset[] = [];
  for (const file of await listWorktreeChangesetFiles(worktree)) {
    const path = `${CHANGESET_PREFIX}${file}`;
    const text = headPaths.has(path)
      ? undefined
      : await readTextIfFile(join(worktree, CHANGESET_FOLDER, file));
    if (text !== undefined) added.push({ path, text });
  }
  return added;
}

function committedChangesetsSinceBase(
  repository: string,
  baseBranch: string,
  env: ProcessEnvMap,
): readonly AddedChangeset[] {
  const baseRef =
    resolveRefIfPresent(repository, `origin/${baseBranch}`, env) ??
    resolveRefIfPresent(repository, baseBranch, env);
  const head = resolveRefIfPresent(repository, "HEAD", env);
  if (baseRef === undefined || head === undefined) {
    return [];
  }
  const mergeBase = readGitOutput(
    repository,
    ["merge-base", baseRef, head],
    env,
  );
  return mergeBase === undefined || mergeBase === head
    ? []
    : repositoryAddedChangesets(repository, mergeBase, head, env);
}

async function readRepositoryChangesetConfig(
  worktree: string,
  allowConflictFallback: boolean,
): Promise<ChangesetConfig | undefined> {
  await assertNotSymlinkPath(
    join(worktree, CHANGESET_FOLDER),
    CHANGESET_FOLDER,
  );
  const configText = await readTextIfFile(
    join(worktree, CHANGESET_FOLDER, CHANGESET_CONFIG_FILE),
  );
  return configText === undefined
    ? undefined
    : parseChangesetConfig(configText, worktree, allowConflictFallback);
}

async function resolveRepositoryChangesetPlan(
  options: RepositoryChangesetOptions,
  allowConflictFallback: boolean,
): Promise<
  | {
      readonly plan: TemplateUpgradeChangesetPlan;
      readonly packageNames: readonly string[];
    }
  | undefined
> {
  const { repository, worktree, fileName, summary, env } = options;
  const config = await readRepositoryChangesetConfig(
    worktree,
    allowConflictFallback,
  );
  if (config === undefined) {
    return undefined;
  }
  const packageNames = await readChangesetPackages({
    repository,
    worktree,
    changedPaths: options.changedPaths ?? readWorktreePaths(worktree, env),
    changedFilePatterns: config.changedFilePatterns,
    ignoredPackages: config.ignoredPackages,
    allowConflictFallback,
    env,
  });
  if (packageNames === undefined) {
    return undefined;
  }
  const added = [
    ...(await addedWorktreeChangesets(worktree, env)),
    ...committedChangesetsSinceBase(repository, config.baseBranch, env),
  ];
  if (addedChangesetsNamePackages(added, packageNames)) {
    return undefined;
  }
  return {
    plan: Object.freeze({
      path: `${CHANGESET_PREFIX}${fileName}`,
      level: packageNames.length === 0 ? "none" : "patch",
      summary,
    }),
    packageNames,
  };
}

export async function planRepositoryChangeset(
  options: RepositoryChangesetOptions,
): Promise<TemplateUpgradeChangesetPlan | undefined> {
  const resolved = await resolveRepositoryChangesetPlan(options, true);
  return resolved?.plan;
}

export async function writeRepositoryChangeset(
  options: RepositoryChangesetOptions,
): Promise<
  (TemplateUpgradeChangesetPlan & { readonly createdPath?: string }) | undefined
> {
  const resolved = await resolveRepositoryChangesetPlan(options, false);
  if (resolved === undefined) {
    return undefined;
  }
  const { plan, packageNames } = resolved;
  const releases =
    packageNames.length === 0
      ? ["--empty"]
      : ["--patch", packageNames.join(",")];
  const { worktree, env } = options;
  const beforeFiles = new Set(await listWorktreeChangesetFiles(worktree));
  const run = runBunStep({
    worktree,
    args: ["run", "--bun", "changeset", "add", ...releases, "-m", plan.summary],
    timeoutMilliseconds: CHANGESET_TIMEOUT_MS,
    env,
  });
  if (!run.ok) {
    const detail = run.output === "" ? "" : `: ${run.output}`;
    throw new CliError(
      "changeset_add_failed",
      `cannot write changeset ${plan.path} with changeset add${detail}`,
      `run bun install in ${formatCommandPath(worktree)}, or add ${plan.path} with bun run --bun changeset add ${releases.join(" ")} -m ${JSON.stringify(plan.summary)}, then rerun`,
      1,
      false,
    );
  }
  const afterFiles = await listWorktreeChangesetFiles(worktree);
  const addedFiles = afterFiles.filter((file) => !beforeFiles.has(file));
  if (addedFiles.length !== 1) {
    const listed = addedFiles.length === 0 ? "" : ` (${addedFiles.join(", ")})`;
    throw new CliError(
      "changeset_add_unexpected_files",
      `expected changeset add to create 1 file under ${CHANGESET_PREFIX}, found ${addedFiles.length}${listed}`,
      `inspect ${formatCommandPath(join(worktree, CHANGESET_FOLDER))}, remove unexpected changeset files or add ${plan.path}, then rerun`,
      1,
      false,
    );
  }
  const [createdFile] = addedFiles;
  const targetFile = basename(plan.path);
  let createdPath: string | undefined;
  if (createdFile !== undefined && createdFile !== targetFile) {
    createdPath = `${CHANGESET_PREFIX}${createdFile}`;
    const sourcePath = join(worktree, CHANGESET_FOLDER, createdFile);
    const targetPath = join(worktree, CHANGESET_FOLDER, targetFile);
    await assertNotSymlinkPath(sourcePath, createdPath);
    await assertNotSymlinkPath(targetPath, plan.path);
    await rename(sourcePath, targetPath);
  }
  return createdPath === undefined
    ? plan
    : Object.freeze({ ...plan, createdPath });
}

function changesetText(
  packageNames: readonly string[],
  summary: string,
): string {
  const releases = packageNames.map((name) => `"${name}": patch`).join("\n");
  return `---\n${releases}\n---\n\n${summary}\n`;
}

export async function writeChangesetFile(
  options: RepositoryChangesetOptions,
): Promise<TemplateUpgradeChangesetPlan | undefined> {
  const resolved = await resolveRepositoryChangesetPlan(options, false);
  if (resolved === undefined) {
    return undefined;
  }
  const { plan, packageNames } = resolved;
  const targetPath = join(options.worktree, plan.path);
  await assertNotSymlinkPath(targetPath, plan.path);
  await writeFile(targetPath, changesetText(packageNames, plan.summary));
  return plan;
}

function upgradeChangesetOptions(
  options: TemplateUpgradeChangesetOptions,
): RepositoryChangesetOptions {
  const base7 = options.baseCommit.slice(0, 7);
  const target7 = options.targetCommit.slice(0, 7);
  return {
    repository: options.repository,
    worktree: options.worktree,
    fileName: `template-upgrade-${target7}.md`,
    summary: `Upgraded template ${base7} to ${target7}`,
    env: options.env,
  };
}

export async function planTemplateUpgradeChangeset(
  options: TemplateUpgradeChangesetOptions,
): Promise<TemplateUpgradeChangesetPlan | undefined> {
  return await planRepositoryChangeset(upgradeChangesetOptions(options));
}

export async function writeTemplateUpgradeChangeset(
  options: TemplateUpgradeChangesetOptions,
): Promise<TemplateUpgradeChangesetPlan | undefined> {
  return await writeChangesetFile(upgradeChangesetOptions(options));
}
