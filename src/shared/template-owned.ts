import { createHash } from "node:crypto";
import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { isRecipeCopyPath, isSharedPath } from "./layout-paths.ts";
import { type Layout, ONE_PACKAGE_LAYOUT } from "./layout.ts";
import { agentDocBlocks } from "../../scripts/check-standards-block.ts";
import {
  OLD_TEMPLATE_JSON_FILE,
  STANDARDS_FILE,
  TEMPLATE_JSON_FILE,
} from "./recipe.ts";

const LOCK_FILE = "bun.lock";
const RECORDED_HITS_FOLDER = "recorded-hits/";
const REPOSITORY_EDITED_TEMPLATE_FILES: ReadonlySet<string> = new Set([
  "GLOSSARY.md",
  "GLOSSARY-MAP.md",
  STANDARDS_FILE,
  "mise.lock",
  ...agentDocBlocks.map(({ file }) => file),
]);

export type TemplateUpgradeFileLabel =
  | "generated"
  | "shared"
  | "repository"
  | "template";

export function isTemplateStampPath(relativePath: string): boolean {
  return (
    relativePath === TEMPLATE_JSON_FILE ||
    relativePath === OLD_TEMPLATE_JSON_FILE
  );
}

export function templateUpgradeFileLabel(
  relativePath: string,
  layout: Layout = ONE_PACKAGE_LAYOUT,
): TemplateUpgradeFileLabel {
  if (
    isTemplateStampPath(relativePath) ||
    relativePath === LOCK_FILE ||
    relativePath.startsWith(".claude/skills/")
  ) {
    return "generated";
  }
  if (isRecipeCopyPath(relativePath, layout)) return "repository";
  return isSharedPath(relativePath, layout) ? "shared" : "template";
}

function isTemplateOwnedPath(relativePath: string, layout: Layout): boolean {
  return (
    templateUpgradeFileLabel(relativePath, layout) === "template" &&
    !REPOSITORY_EDITED_TEMPLATE_FILES.has(relativePath) &&
    !relativePath.startsWith(RECORDED_HITS_FOLDER)
  );
}

function gitBlobId(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex")
    .slice(0, 12);
}

async function templateOwnedEntry(
  root: string,
  relativePath: string,
): Promise<string> {
  const path = join(root, relativePath);
  const stats = await lstat(path);
  if (stats.isSymbolicLink())
    return `120000 ${gitBlobId(new TextEncoder().encode(await readlink(path)))}`;
  const mode = (stats.mode & 0o100) === 0 ? "100644" : "100755";
  return `${mode} ${gitBlobId(await readFile(path))}`;
}

export async function templatePathFields(
  root: string,
  paths: readonly string[],
  layout: Layout,
): Promise<string> {
  const owned = await templateOwnedEntries(root, paths, layout);
  const nonOwned = paths.filter((path) => !Object.hasOwn(owned, path));
  return JSON.stringify(
    {
      templatePaths: nonOwned,
      templateOwnedPaths: owned,
    },
    null,
    2,
  ).slice(1, -1);
}

async function templateOwnedEntries(
  root: string,
  paths: readonly string[],
  layout: Layout,
): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  for (const path of paths.filter((each) => isTemplateOwnedPath(each, layout)))
    entries[path] = await templateOwnedEntry(root, path);
  return entries;
}
