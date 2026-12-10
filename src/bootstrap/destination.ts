import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readdir, rename, rm, rmdir } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { CliError } from "../shared/cli-error.ts";
import { TEMPLATE_JSON_FILE } from "../shared/recipe.ts";

const SCHEMA_VERSION = 1;

export interface BootstrapResult {
  destination: string;
  generatedFiles: number;
  runId: string;
  schemaVersion: number;
  sourcePacket: string;
  status: "created";
}

export interface StagedBootstrap {
  readonly destination: string;
  readonly destinationState: "absent" | "empty";
  readonly generatedFiles: number;
  readonly sourcePacket: string;
  readonly staging: string;
}

function isInsideTemplate(destination: string, templateRoot: string): boolean {
  const fromTemplate = relative(templateRoot, destination);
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

export async function requireDestination(
  destination: string,
  templateRoot: string,
): Promise<"absent" | "empty"> {
  if (isInsideTemplate(destination, templateRoot)) {
    throw new CliError(
      "destination_inside_template",
      "destination must be outside the template repository",
      "choose a fresh destination outside this checkout",
      3,
      true,
    );
  }
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(destination);
  } catch (error) {
    if (
      error instanceof Error &&
      Object.hasOwn(error, "code") &&
      Reflect.get(error, "code") === "ENOENT"
    )
      return "absent";
    throw error;
  }
  if (!stats.isDirectory() || stats.isSymbolicLink())
    throw destinationRefusal(
      "destination already exists and is not an empty directory",
    );
  if ((await readdir(destination)).length > 0)
    throw destinationRefusal("destination already contains files");
  return "empty";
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

export async function lstatIfPresent(path: string) {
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

export async function copyFolderContents(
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

export async function removeBootstrapStaging(staging: string): Promise<void> {
  await rm(staging, { force: true, recursive: true });
}

export function generatedRepositoryReady(destination: string): boolean {
  return (
    existsSync(join(destination, "package.json")) &&
    existsSync(join(destination, TEMPLATE_JSON_FILE))
  );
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
