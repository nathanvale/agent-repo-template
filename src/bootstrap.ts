import {
  checkRoutesBlock,
  generatedNamesCommand,
  namingRoutesBlock,
  turborepoBlock,
} from "./agents-routes.ts";
import {
  markedBlockOf,
  markedBlockRecord,
  replaceMarkedBlock,
} from "../scripts/marked-block.ts";
import { publicSurfaceFile } from "../scripts/surface-match.ts";
import { randomUUID } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BootstrapOptions,
  HELP,
  parseArgs,
  resolveRepositoryName,
  normalizeSourcePacket,
} from "./bootstrap-arguments.ts";
import { CliError, writeCliError } from "./cli-error.ts";
import {
  clonePin,
  findSiblingKernel,
  generatedPin,
  readKernelPin,
} from "./kernel-pin.ts";
import { type KernelSeam, readKernel } from "./kernel-reader.ts";
import {
  type RecipeCopy,
  copiesOf,
  KERNEL_LOCKFILE,
  KERNEL_RECIPE,
  type Recipe,
  SKILL_FOLDER,
  STANDARDS_BLOCK,
  STANDARDS_FILE,
  TEMPLATE_JSON_FILE,
} from "./recipe.ts";
import { decodeUtf8Strict } from "./template-upgrade-git.ts";
import { PACKAGE_NAME_ENV, substituteTokens } from "./token-substitution.ts";

const SCHEMA_VERSION = 1;
const TEMPLATE_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

export interface BootstrapResult {
  destination: string;
  generatedFiles: number;
  runId: string;
  schemaVersion: number;
  sourcePacket: string;
  status: "created";
}

export interface BootstrapPlan extends BootstrapOptions {
  readonly packageName?: string;
  readonly kernelPin: string;
  readonly kernelCommit: string;
  readonly lockfile: Uint8Array | undefined;
  readonly templateRevision?: string;
  readonly templateDirty?: boolean;
}

export interface StagedBootstrap {
  readonly destination: string;
  readonly destinationState: "absent" | "empty";
  readonly generatedFiles: number;
  readonly sourcePacket: string;
  readonly staging: string;
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (
      error instanceof Error &&
      Object.hasOwn(error, "code") &&
      Reflect.get(error, "code") === "ENOENT"
    )
      return undefined;
    throw error;
  }
}

function isInsideTemplate(destination: string): boolean {
  const fromTemplate = relative(TEMPLATE_ROOT, destination);
  return (
    fromTemplate === "" ||
    (!fromTemplate.startsWith("..") && !isAbsolute(fromTemplate))
  );
}

function destinationRefusal(message: string): CliError {
  return new CliError(
    "destination_not_empty",
    message,
    "choose a new or empty directory; existing bytes were preserved",
    3,
    true,
  );
}

async function validateDestination(
  destination: string,
): Promise<"absent" | "empty"> {
  if (isInsideTemplate(destination)) {
    throw new CliError(
      "destination_inside_template",
      "destination must be outside the template repository",
      "choose a fresh destination outside this checkout",
      3,
      true,
    );
  }
  const stats = await lstatIfPresent(destination);
  if (stats === undefined) return "absent";
  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw destinationRefusal(
      "destination already exists and is not an empty directory",
    );
  if ((await readdir(destination)).length > 0)
    throw destinationRefusal("destination already contains files");
  return "empty";
}

async function copyDirectoryContents(
  source: string,
  destination: string,
  only: readonly string[] | undefined,
): Promise<void> {
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (only !== undefined && !only.includes(entry.name)) continue;
    await cp(join(source, entry.name), join(destination, entry.name), {
      errorOnExist: true,
      force: false,
      recursive: entry.isDirectory(),
    });
  }
}

function sourceRefusal(source: string, code: string, message: string) {
  const path = relative(TEMPLATE_ROOT, source);
  return new CliError(
    code,
    `${message}: ${path}`,
    `run git restore ${path} in the template repository`,
    1,
    false,
  );
}

async function requireSourceFolder(source: string): Promise<void> {
  const stats = await lstatIfPresent(source);
  if (stats === undefined)
    throw sourceRefusal(
      source,
      "recipe_source_missing",
      "recipe folder is missing",
    );
  if (!stats.isDirectory())
    throw sourceRefusal(
      source,
      "recipe_source_wrong_type",
      "recipe folder is not a folder",
    );
}

async function requireSourceFile(source: string): Promise<void> {
  const stats = await lstatIfPresent(source);
  if (stats === undefined)
    throw sourceRefusal(
      source,
      "recipe_source_missing",
      "recipe file is missing",
    );
  if (!stats.isFile())
    throw sourceRefusal(
      source,
      "recipe_source_wrong_type",
      "recipe file is not a regular file",
    );
}

async function requireCopySource(copy: RecipeCopy): Promise<void> {
  const folder = join(TEMPLATE_ROOT, copy.from);
  await requireSourceFolder(folder);
  for (const name of copy.only ?? []) {
    await requireSourceFile(join(folder, name));
  }
}

async function requireRecipeSources(recipe: Recipe): Promise<void> {
  await Promise.all(copiesOf(recipe).map(requireCopySource));
}

async function copyRecipe(recipe: Recipe, staging: string): Promise<void> {
  for (const copy of copiesOf(recipe)) {
    const into = join(staging, copy.into);
    await mkdir(into, { recursive: true });
    await copyDirectoryContents(
      join(TEMPLATE_ROOT, copy.from),
      into,
      copy.only,
    );
  }
}

async function linkSkills(staging: string): Promise<void> {
  const skills = join(staging, SKILL_FOLDER);
  if ((await lstatIfPresent(skills)) === undefined) return;
  const links = join(staging, ".claude", "skills");
  await mkdir(links, { recursive: true });
  for (const name of await readdir(skills))
    await symlink(join("..", "..", SKILL_FOLDER, name), join(links, name));
}

async function installStaging(
  staging: string,
  destination: string,
  destinationState: "absent" | "empty",
): Promise<void> {
  if (destinationState === "empty") {
    await rmdir(destination);
  }
  try {
    await rename(staging, destination);
  } catch (error) {
    if (destinationState === "empty") {
      await mkdir(destination);
    }
    throw error;
  }
}

const GIT_MILLISECONDS = 4_000;

function templateIdentity(args: string[]) {
  const child = Bun.spawnSync(["git", "-C", TEMPLATE_ROOT, ...args], {
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: GIT_MILLISECONDS,
    killSignal: "SIGKILL",
  });
  if (child.exitedDueToTimeout)
    throw new CliError(
      "template_revision_unavailable",
      `git ${args.join(" ")} did not finish within ${GIT_MILLISECONDS} ms while reading the template's commit`,
      "run that git command by hand in the template to see where it waits, then rerun the same command",
      1,
      false,
    );
  if (child.exitCode !== 0)
    throw new CliError(
      "template_revision_unavailable",
      "cannot read the template's commit with git",
      "rerun from a git clone of the template",
      1,
      false,
    );
  return child.stdout.toString().trim();
}

const COMMENT_GUIDANCE = `## Comments

Lint refuses a comment in code, so say it in a name, a type or a test title.
A comment that opens with \`Platform:\` or \`Interface:\` makes a claim that a reviewer checks. It is not a way to keep a comment.

The lint rule files in config/ are the template's. Change a lint rule in the template, not here.
`;

function unquoteYamlValue(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function skillPurpose(text: string, name: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  const raw =
    frontmatter === undefined
      ? undefined
      : /^description:\s*(.+)$/m.exec(frontmatter)?.[1];
  const description = raw === undefined ? "" : unquoteYamlValue(raw);
  if (description === "") return name;
  const period = description.indexOf(". ");
  const sentence = period >= 0 ? description.slice(0, period) : description;
  const cleaned = sentence.replace(/\.$/, "").trim();
  return cleaned === "" ? name : cleaned;
}

async function skillGuidance(staging: string): Promise<string> {
  const skills = join(staging, SKILL_FOLDER);
  if ((await lstatIfPresent(skills)) === undefined) return "";
  const names = (await readdir(skills, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (names.length === 0) return "";
  const lines: string[] = [];
  for (const name of names) {
    const skillPath = `${SKILL_FOLDER}/${name}/SKILL.md`;
    const bytes = await readFile(join(skills, name, "SKILL.md"));
    const text = decodeUtf8Strict(bytes, skillPath);
    const purpose = skillPurpose(text, name);
    lines.push(`- ${purpose}: read \`${skillPath}\`.`);
  }
  return `The kernel's skills are installed under \`${SKILL_FOLDER}/\` (and linked under \`.claude/skills/\`). Read the matching skill before working:\n\n${lines.join("\n")}\n\n`;
}

async function writeStandardsBlock(staging: string): Promise<string> {
  const block = markedBlockOf(
    decodeUtf8Strict(
      await readFile(join(TEMPLATE_ROOT, STANDARDS_FILE)),
      STANDARDS_FILE,
    ),
    STANDARDS_BLOCK,
  );
  const path = join(staging, STANDARDS_FILE);
  await writeFile(
    path,
    replaceMarkedBlock(
      decodeUtf8Strict(await readFile(path), STANDARDS_FILE),
      STANDARDS_BLOCK,
      block,
    ),
  );
  return markedBlockRecord(block);
}

async function writeRepositoryContext(
  staging: string,
  options: BootstrapOptions,
  recipe: Recipe,
  templateState: { readonly revision: string; readonly dirty: boolean },
): Promise<void> {
  const codingStandardsBlockSha256 = await writeStandardsBlock(staging);
  const metadata = {
    name: options.name,
    templateRevision: templateState.revision,
    templateDirty: templateState.dirty,
    sourcePacket: options.sourcePacket,
    codingStandardsBlockSha256,
    checkRoutesBlockSha256: markedBlockRecord(checkRoutesBlock()),
    namingRoutesBlockSha256: markedBlockRecord(
      namingRoutesBlock(generatedNamesCommand),
    ),
  };
  await writeFile(
    join(staging, TEMPLATE_JSON_FILE),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  const check = recipe.checkCommand;
  const skills = await skillGuidance(staging);
  await writeFile(
    join(staging, "AGENTS.md"),
    `# Repository commands\n\n${skills}Use the existing repository CLI at src/cli.ts. Add commands through src/commands.ts.\nKeep domain implementation in separate files and preserve one public application CLI.\n\nBefore naming a file, folder or symbol, look in the glossary first ([glossary map](GLOSSARY-MAP.md)); if it has a word for this, use it.\nNames check: bun run check:names --staged, or --against <base> for a pull request.\n\nCheck command: ${check}\nPR check, before handing back or pushing: bun run check:pr (override the base with BASE=<commit>).\nEvery pull request that changes the package needs a changeset: run bunx changeset add (or --empty).\nSmoke: bun run start --help\nSource packet: ${options.sourcePacket}\n\n${checkRoutesBlock()}\n\n${namingRoutesBlock(generatedNamesCommand)}\n\n${turborepoBlock()}\n\n${COMMENT_GUIDANCE}`,
  );
}

async function readGeneratedPackageName(staging: string): Promise<string> {
  const packagePath = join(staging, "package.json");
  const bytes = await readFile(packagePath);
  const text = decodeUtf8Strict(bytes, "package.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CliError(
      "repository_name_missing",
      "generated package.json is not valid JSON",
      "restore generated-repository/settings/package.json in the template repository",
      1,
      false,
    );
  }
  const packageName =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? new Map<string, unknown>(Object.entries(parsed)).get("name")
      : undefined;
  if (typeof packageName !== "string" || packageName.trim() === "") {
    throw new CliError(
      "repository_name_missing",
      'generated package.json does not have a non-empty string "name"',
      'set a non-empty "name" in generated-repository/settings/package.json',
      1,
      false,
    );
  }
  return packageName;
}

function readEnvPackageName(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const raw = env[PACKAGE_NAME_ENV];
  return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

export async function stageBootstrapPlan(
  options: BootstrapPlan,
): Promise<StagedBootstrap> {
  const destinationState = await validateDestination(options.destination);
  const recipe = KERNEL_RECIPE;
  await requireRecipeSources(recipe);
  const revision =
    options.templateRevision ?? templateIdentity(["rev-parse", "HEAD"]);
  const dirty =
    options.templateDirty ??
    templateIdentity(["status", "--porcelain"]).length > 0;

  await mkdir(dirname(options.destination), { recursive: true });
  const staging = await mkdtemp(
    join(dirname(options.destination), ".repo-bootstrap-"),
  );
  try {
    await copyRecipe(recipe, staging);
    await writeRepositoryContext(staging, options, recipe, {
      revision,
      dirty,
    });
    await substituteTokens(staging, {
      name: options.name,
      sourcePacket: options.sourcePacket,
      kernelPin: options.kernelPin,
      kernelCommit: options.kernelCommit,
    });
    const packageName =
      options.packageName ?? (await readGeneratedPackageName(staging));
    const generatedFiles = await substituteTokens(staging, {
      name: options.name,
      packageName,
      sourcePacket: options.sourcePacket,
      kernelPin: options.kernelPin,
      kernelCommit: options.kernelCommit,
    });
    await linkSkills(staging);
    if (options.lockfile !== undefined)
      await writeFile(join(staging, "bun.lock"), options.lockfile);
    const surface = await readFile(join(staging, publicSurfaceFile), "utf8");
    const entries = await readdir(staging, {
      recursive: true,
      withFileTypes: true,
    });
    const links = entries
      .filter((entry) => entry.isSymbolicLink())
      .map((entry) => relative(staging, join(entry.parentPath, entry.name)));
    const paths = entries
      .filter((entry) => entry.isFile() || entry.isSymbolicLink())
      .map((entry) => relative(staging, join(entry.parentPath, entry.name)))
      .filter((path) => !links.some((link) => path.startsWith(`${link}/`)))
      .sort();
    const templatePaths = JSON.stringify(
      { templatePaths: paths },
      null,
      2,
    ).slice(1, -1);
    await writeFile(
      join(staging, publicSurfaceFile),
      `${surface.trimEnd().slice(0, -1).trimEnd()},${templatePaths}}\n`,
    );
    return {
      destination: options.destination,
      destinationState,
      generatedFiles,
      sourcePacket: options.sourcePacket,
      staging,
    };
  } catch (error) {
    await rm(staging, { force: true, recursive: true });
    throw error;
  }
}

export async function installStagedBootstrap(
  staged: StagedBootstrap,
): Promise<BootstrapResult> {
  try {
    await installStaging(
      staged.staging,
      staged.destination,
      staged.destinationState,
    );
    return {
      destination: staged.destination,
      generatedFiles: staged.generatedFiles,
      runId: randomUUID(),
      schemaVersion: SCHEMA_VERSION,
      sourcePacket: staged.sourcePacket,
      status: "created",
    };
  } finally {
    await rm(staged.staging, { force: true, recursive: true });
  }
}

async function bootstrap(options: BootstrapPlan): Promise<BootstrapResult> {
  return installStagedBootstrap(await stageBootstrapPlan(options));
}

export type KernelBootstrap = {
  readonly destination: string;
  readonly name?: string;
  readonly packageName?: string;
  readonly sourcePacket: string;
  readonly kernel: KernelSeam;
  readonly declarationPath?: string;
  readonly lockfile: "committed" | "none" | Uint8Array;
  readonly kernelFrom?: "remote" | "clone";
};

async function lockfileFor(lockfile: KernelBootstrap["lockfile"]) {
  if (lockfile !== "committed")
    return lockfile === "none" ? undefined : lockfile.slice();
  const path = join(TEMPLATE_ROOT, KERNEL_LOCKFILE);
  if ((await lstatIfPresent(path))?.isFile() !== true)
    throw new CliError(
      "kernel_lockfile_missing",
      `the template has no kernel lockfile at ${KERNEL_LOCKFILE}`,
      "run bun run pin:move with the pinned commit to write it, then run Bootstrap again",
      1,
      false,
    );
  return new Uint8Array(await readFile(path));
}

export async function bootstrapWithKernel(
  request: KernelBootstrap,
): Promise<BootstrapResult> {
  const { destination, packageName, declarationPath, kernelFrom } = request;
  const { kernel: seam, lockfile: given } = request;
  const kernel = { repository: seam.repository, commit: seam.commit };
  const sourcePacket = normalizeSourcePacket(request.sourcePacket);
  const name = resolveRepositoryName(destination, request.name);
  const { commit } = readKernel(kernel, declarationPath);
  const lockfile = await lockfileFor(given);
  return bootstrap({
    destination: resolve(destination),
    json: false,
    name,
    ...(packageName === undefined ? {} : { packageName }),
    sourcePacket,
    kernelPin:
      kernelFrom === "clone"
        ? clonePin(kernel)
        : generatedPin(readKernelPin(TEMPLATE_ROOT), commit),
    kernelCommit: commit,
    lockfile,
  });
}

export async function planBootstrapOnKernel(
  options: Omit<BootstrapOptions, "name"> & {
    readonly name?: string | undefined;
  },
): Promise<BootstrapPlan> {
  const destination = resolve(options.destination);
  const pin = readKernelPin(TEMPLATE_ROOT);
  const { commit } = readKernel({
    repository: findSiblingKernel(TEMPLATE_ROOT, process.env),
    commit: pin.commit,
  });
  const lockfile = await lockfileFor("committed");
  const packageName = readEnvPackageName(process.env);
  await validateDestination(destination);
  await requireRecipeSources(KERNEL_RECIPE);
  const templateRevision = templateIdentity(["rev-parse", "HEAD"]);
  const templateDirty = templateIdentity(["status", "--porcelain"]).length > 0;
  return {
    destination,
    json: false,
    name: resolveRepositoryName(destination, options.name),
    ...(packageName === undefined ? {} : { packageName }),
    sourcePacket: normalizeSourcePacket(options.sourcePacket),
    kernelPin: generatedPin(pin, commit),
    kernelCommit: commit,
    lockfile,
    templateRevision,
    templateDirty,
  };
}

async function main(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  try {
    const options = parseArgs(argv);
    if (options === "help") {
      process.stdout.write(HELP);
      return 0;
    }
    const result = await bootstrap(await planBootstrapOnKernel(options));
    process.stdout.write(
      options.json
        ? `${JSON.stringify(result)}\n`
        : `Created a repository at ${result.destination}, with the kernel at the template's Pin\n`,
    );
    return 0;
  } catch (error) {
    return writeCliError(error, json);
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
