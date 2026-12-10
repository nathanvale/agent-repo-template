import {
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { CliError, decodeUtf8Strict } from "../shared/cli-error.ts";
import type { FrontDoorPackage } from "../shared/layout.ts";
import {
  OVERLAY_FOLDER,
  overlayTargetOf,
  PATH_MAP,
  workspacePathOf,
} from "../shared/recipe.ts";
import { lstatIfPresent } from "./destination.ts";

type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

type JsonObject = { readonly [key: string]: JsonValue };

const LINE_WIDTH = 80;
const INDENT = "  ";

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  if (typeof value !== "object")
    return ["boolean", "number", "string"].includes(typeof value);
  return Object.values(value).every(isJsonValue);
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergePatch(
  target: JsonValue | undefined,
  patch: JsonValue,
): JsonValue {
  if (!isJsonObject(patch)) return patch;
  const base = isJsonObject(target) ? target : {};
  const keys = [
    ...Object.keys(base),
    ...Object.keys(patch).filter((key) => !Object.hasOwn(base, key)),
  ];
  return Object.fromEntries(
    keys.flatMap((key): [string, JsonValue][] => {
      if (!Object.hasOwn(patch, key)) return [[key, base[key] ?? null]];
      const change = patch[key] ?? null;
      return change === null ? [] : [[key, mergePatch(base[key], change)]];
    }),
  );
}

function inlineItem(item: JsonValue): string | undefined {
  if (isJsonArray(item)) return inlineArray(item);
  if (isJsonObject(item))
    return Object.keys(item).length === 0 ? "{}" : undefined;
  return JSON.stringify(item);
}

function inlineArray(value: readonly JsonValue[]): string | undefined {
  const items = value.map(inlineItem);
  return items.every((item) => item !== undefined)
    ? `[${items.join(", ")}]`
    : undefined;
}

function printJson(
  value: JsonValue,
  depth: number,
  lineAround: number,
  expandArrays: boolean,
): string {
  const inner = INDENT.repeat(depth + 1);
  const outer = INDENT.repeat(depth);
  const tail = (index: number, length: number) => (index < length - 1 ? 1 : 0);
  if (isJsonArray(value)) {
    if (value.length === 0) return "[]";
    const inline = expandArrays ? undefined : inlineArray(value);
    if (inline !== undefined && lineAround + inline.length <= LINE_WIDTH)
      return inline;
    const items = value.map(
      (item, index) =>
        `${inner}${printJson(item, depth + 1, inner.length + tail(index, value.length), expandArrays)}`,
    );
    return `[\n${items.join(",\n")}\n${outer}]`;
  }
  if (isJsonObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const members = entries.map(([key, member], index) => {
      const head = `${inner}${JSON.stringify(key)}: `;
      return `${head}${printJson(member, depth + 1, head.length + tail(index, entries.length), expandArrays)}`;
    });
    return `{\n${members.join(",\n")}\n${outer}}`;
  }
  return JSON.stringify(value);
}

function formatJson(value: JsonValue, path: string): string {
  const expandArrays = basename(path) === "package.json";
  return `${printJson(value, 0, 0, expandArrays)}\n`;
}

function parsedText(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

function parseJson(text: string, path: string): JsonValue {
  const parsed = parsedText(text);
  if (isJsonValue(parsed)) return parsed;
  throw new CliError(
    "overlay_json_invalid",
    `${path} is not valid JSON, so the Overlay cannot merge its keys`,
    `restore ${path} in the template repository`,
    1,
    false,
  );
}

async function readJson(path: string, label: string): Promise<JsonValue> {
  return parseJson(decodeUtf8Strict(await readFile(path), label), label);
}

function mergeJsonKeys(base: JsonValue, keys: JsonValue, path: string): string {
  return formatJson(mergePatch(base, keys), path);
}

async function removeEmptyFolders(
  staging: string,
  path: string,
): Promise<void> {
  let folder = dirname(path);
  while (folder !== ".") {
    if ((await readdir(join(staging, folder))).length > 0) return;
    await rmdir(join(staging, folder));
    folder = dirname(folder);
  }
}

async function movePathMap(
  staging: string,
  frontDoorPackage: FrontDoorPackage,
): Promise<void> {
  for (const path of PATH_MAP.keys()) {
    if ((await lstatIfPresent(join(staging, path)))?.isFile() !== true)
      throw new CliError(
        "path_map_source_missing",
        `the Path map moves ${path}, but the one-package recipe did not write it`,
        "restore the file in the recipe, or remove its row from PATH_MAP in src/shared/recipe.ts",
        1,
        false,
      );
    const target = workspacePathOf(path, frontDoorPackage);
    await mkdir(dirname(join(staging, target)), { recursive: true });
    await rename(join(staging, path), join(staging, target));
    await removeEmptyFolders(staging, path);
  }
}

async function overlayFiles(overlay: string): Promise<readonly string[]> {
  const entries = await readdir(overlay, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(overlay, join(entry.parentPath, entry.name)))
    .toSorted();
}

async function copyOverlayFile(
  overlay: string,
  staging: string,
  path: string,
  frontDoorPackage: FrontDoorPackage,
): Promise<"merged" | "copied"> {
  const target = overlayTargetOf(path, frontDoorPackage);
  const source = join(overlay, path);
  const counterpart = await lstatIfPresent(join(staging, target));
  if (counterpart?.isFile() === true && path.endsWith(".json")) {
    const keys = await readJson(source, `${OVERLAY_FOLDER}/${path}`);
    const base = await readJson(join(staging, target), target);
    await writeFile(join(staging, target), mergeJsonKeys(base, keys, target));
    return "merged";
  }
  await mkdir(dirname(join(staging, target)), { recursive: true });
  await cp(source, join(staging, target), { force: true });
  return "copied";
}

export async function writeWorkspaceLayout(
  templateRoot: string,
  staging: string,
  frontDoorPackage: FrontDoorPackage,
): Promise<readonly string[]> {
  await movePathMap(staging, frontDoorPackage);
  const overlay = join(templateRoot, OVERLAY_FOLDER);
  const merged: string[] = [];
  for (const path of await overlayFiles(overlay))
    if (
      (await copyOverlayFile(overlay, staging, path, frontDoorPackage)) ===
      "merged"
    )
      merged.push(overlayTargetOf(path, frontDoorPackage));
  return merged;
}

export async function formatMergedJson(
  staging: string,
  merged: readonly string[],
): Promise<void> {
  for (const path of merged)
    await writeFile(
      join(staging, path),
      formatJson(await readJson(join(staging, path), path), path),
    );
}
