import {
  agentSkillsBlock,
  checkRoutesBlock,
  namingRoutesBlock,
  pullRequestsBlock,
  turborepoBlock,
  upgradeRoutesBlock,
} from "./agents-routes.ts";
import { agentsFileParts } from "./agents-file.ts";
import { markedBlockRecord } from "../../scripts/marked-block.ts";
import {
  recordGlossaryBlock,
  recordTemplateFiles,
  writeAgentDocBlocks,
  writeStandardsBlock,
} from "./recorded-blocks.ts";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import { publicSurfaceFile } from "../../scripts/surface-match.ts";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BootstrapOptions,
  HELP,
  parseArgs,
  resolveRepositoryName,
  normalizeSourcePacket,
} from "./arguments.ts";
import {
  type BootstrapResult,
  copyFolderContents,
  installStagedBootstrap,
  lstatIfPresent,
  requireDestination,
  type StagedBootstrap,
} from "./destination.ts";
import {
  CliError,
  decodeUtf8Strict,
  RUNTIME_FAILURE_REPAIR,
  writeCliError,
} from "../shared/cli-error.ts";
import {
  clonePin,
  findSiblingKernel,
  generatedPin,
  readKernelPin,
} from "../pin/pin.ts";
import { type KernelSeam, readKernel } from "../kernel/kernel.ts";
import {
  frontDoorPackageName,
  type Layout,
  ONE_PACKAGE_LAYOUT,
} from "../shared/layout.ts";
import { formatMergedJson, writeWorkspaceLayout } from "./overlay.ts";
import { templatePathFields } from "../shared/template-owned.ts";
import {
  type RecipeCopy,
  copiesOf,
  KERNEL_RECIPE,
  OVERLAY_FOLDER,
  type Recipe,
  SKILL_FOLDER,
  TEMPLATE_JSON_FILE,
} from "../shared/recipe.ts";
import {
  kernelLockfileFor,
  type KernelLockfileRequest,
} from "./kernel-lockfile.ts";
import {
  PACKAGE_NAME_ENV,
  substituteTokens,
} from "../shared/token-substitution.ts";
import { refusalDocsUrl, runEntry } from "../../scripts/refusal-entry.ts";

const TEMPLATE_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

export { type BootstrapResult, installStagedBootstrap, type StagedBootstrap };

export async function removeBootstrapStaging(staging: string): Promise<void> {
  await rm(staging, { force: true, recursive: true });
}

export function generatedRepositoryReady(destination: string): boolean {
  return (
    existsSync(join(destination, "package.json")) &&
    existsSync(join(destination, TEMPLATE_JSON_FILE))
  );
}

export interface BootstrapPlan extends BootstrapOptions {
  readonly packageName?: string;
  readonly kernelPin: string;
  readonly kernelCommit: string;
  readonly lockfile: Uint8Array | undefined;
  readonly templateRevision?: string;
  readonly templateDirty?: boolean;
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

async function requireRecipeSources(
  recipe: Recipe,
  layout: Layout,
): Promise<void> {
  await Promise.all(copiesOf(recipe).map(requireCopySource));
  if (layout.kind === "workspace")
    await requireSourceFolder(join(TEMPLATE_ROOT, OVERLAY_FOLDER));
}

async function copyRecipe(recipe: Recipe, staging: string): Promise<void> {
  for (const copy of copiesOf(recipe)) {
    const into = join(staging, copy.into);
    await mkdir(into, { recursive: true });
    await copyFolderContents(join(TEMPLATE_ROOT, copy.from), into, copy.only);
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

const GIT_MILLISECONDS = 4_000;
const AGENTS_FILE = "AGENTS.md";

function templateIdentity(args: string[]) {
  const child = Bun.spawnSync(["git", "-C", TEMPLATE_ROOT, ...args], {
    env: gitEnvironment(process.env),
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

async function writeRepositoryContext(
  staging: string,
  options: BootstrapOptions,
  recipe: Recipe,
  templateState: { readonly revision: string; readonly dirty: boolean },
): Promise<void> {
  const codingStandardsBlockSha256 = await writeStandardsBlock(
    TEMPLATE_ROOT,
    staging,
  );
  const agentDocRecords = await writeAgentDocBlocks(staging);
  const glossaryRecord = await recordGlossaryBlock(staging);
  const metadata = {
    name: options.name,
    templateRevision: templateState.revision,
    templateDirty: templateState.dirty,
    sourcePacket: options.sourcePacket,
    codingStandardsBlockSha256,
    checkRoutesBlockSha256: markedBlockRecord(checkRoutesBlock()),
    namingRoutesBlockSha256: markedBlockRecord(namingRoutesBlock()),
    upgradeRoutesBlockSha256: markedBlockRecord(upgradeRoutesBlock()),
    agentSkillsBlockSha256: markedBlockRecord(agentSkillsBlock()),
    pullRequestsBlockSha256: markedBlockRecord(pullRequestsBlock()),
    ...agentDocRecords,
    ...glossaryRecord,
    ...(options.layout.kind === "workspace" ? { layout: options.layout } : {}),
  };
  await writeFile(
    join(staging, TEMPLATE_JSON_FILE),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  const check = recipe.checkCommand;
  const { skills, frontDoor, workspace, comments, ...guidance } =
    await agentsFileParts(staging, options.layout);
  await writeFile(
    join(staging, AGENTS_FILE),
    `# Repository commands\n\n${skills}Use the existing repository CLI at ${frontDoor}src/cli.ts. Add commands through ${frontDoor}src/commands.ts.\n${workspace}Keep domain implementation in separate files and preserve one public application CLI.\n\nBefore naming a file, folder or symbol, look in the glossary first ([glossary map](GLOSSARY-MAP.md)); if it has a word for this, use it.\nNames check: bun run check:names --staged, or --against <base> for a pull request.\n\nCheck command, before handing back or pushing: ${check} (it runs the branch gates; override the base with BASE=<commit>).\nEvery pull request that changes the package needs a changeset that names the package and its version level: run bunx changeset add and choose patch, minor or major. An empty changeset passes only when every gated path the branch changes is a package.json.\nSmoke: bun run start --help\nSource packet: ${options.sourcePacket}\n\n${guidance.firstCommit}\n${agentSkillsBlock()}\n\n${pullRequestsBlock()}\n\n${upgradeRoutesBlock()}\n\n${checkRoutesBlock()}\n\n${namingRoutesBlock()}\n\n${turborepoBlock()}\n\n${comments}`,
  );
}

async function readGeneratedPackageName(staging: string): Promise<string> {
  const packagePath = join(staging, "package.json");
  const bytes = await readFile(packagePath);
  const text = decodeUtf8Strict(bytes, "package.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CliError(
      "repository_name_missing",
      "generated package.json is not valid JSON",
      "restore generated-repository/settings/package.json in the template repository",
      1,
      false,
      { cause: error },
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
  const destinationState = await requireDestination(
    options.destination,
    TEMPLATE_ROOT,
  );
  const recipe = KERNEL_RECIPE;
  await requireRecipeSources(recipe, options.layout);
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
    const mergedJson =
      options.layout.kind === "workspace"
        ? await writeWorkspaceLayout(
            TEMPLATE_ROOT,
            staging,
            options.layout.frontDoorPackage,
          )
        : [];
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
      ...(options.layout.kind === "workspace"
        ? {
            frontDoorPackage: frontDoorPackageName(
              options.layout.frontDoorPackage,
            ),
          }
        : {}),
      sourcePacket: options.sourcePacket,
      kernelPin: options.kernelPin,
      kernelCommit: options.kernelCommit,
    });
    await formatMergedJson(staging, mergedJson);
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
    await recordTemplateFiles(staging, paths);
    const templatePaths = await templatePathFields(
      staging,
      paths.filter((path) => path !== AGENTS_FILE),
      options.layout,
    );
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
  readonly lockfile: KernelLockfileRequest;
  readonly kernelFrom?: "remote" | "clone";
  readonly layout?: Layout;
};

export async function bootstrapWithKernel(
  request: KernelBootstrap,
): Promise<BootstrapResult> {
  const { destination, packageName, declarationPath, kernelFrom } = request;
  const { kernel: seam, lockfile: given } = request;
  const layout = request.layout ?? ONE_PACKAGE_LAYOUT;
  const kernel = { repository: seam.repository, commit: seam.commit };
  const sourcePacket = normalizeSourcePacket(request.sourcePacket);
  const name = resolveRepositoryName(destination, request.name);
  const { commit } = readKernel(kernel, declarationPath);
  const lockfile = await kernelLockfileFor(TEMPLATE_ROOT, given, layout);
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
    layout,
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
  const lockfile = await kernelLockfileFor(
    TEMPLATE_ROOT,
    "committed",
    options.layout,
  );
  const packageName = readEnvPackageName(process.env);
  await requireDestination(destination, TEMPLATE_ROOT);
  await requireRecipeSources(KERNEL_RECIPE, options.layout);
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
    layout: options.layout,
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

if (import.meta.main)
  await runEntry(
    {
      check: "bootstrap",
      repair: RUNTIME_FAILURE_REPAIR,
      docs: refusalDocsUrl({ page: "bootstrap" }),
    },
    () => main(process.argv.slice(2)),
  );
