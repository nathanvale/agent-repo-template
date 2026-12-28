import { lstatSync, realpathSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { readRootedText } from "./strict-text.ts";

const STORY_FILE = /\.stories\.tsx?$/;
const STORY_SPECIFIER = /\.stories(?:\.[cm]?[jt]sx?)?(?:[?#].*)?$/;
const TYPESCRIPT_FILE = /\.(?:[cm]?ts|tsx)$/;
const IMPORTING_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SOURCE_BYTE_LIMIT = 16 * 1024 * 1024;

export type OutOfScopeImport = {
  readonly importer: string;
  readonly path: string;
};

type Tried<Value> =
  | { readonly kind: "ok"; readonly value: Value }
  | { readonly kind: "failed"; readonly error: unknown };

function tried<Value>(run: () => Value): Tried<Value> {
  try {
    return { kind: "ok", value: run() };
  } catch (error) {
    return { kind: "failed", error };
  }
}

export function isOutOfScopeFile(path: string): boolean {
  return STORY_FILE.test(path);
}

export function isRegularFile(root: string, path: string): boolean {
  return (
    lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true
  );
}

function transpiler(path: string): Bun.Transpiler {
  // Platform: Bun 1.4.5 supports macro:false; bun-types 1.4.5 omits the boolean overload.
  const macroControl: Record<string, boolean> = { macro: false };
  return new Bun.Transpiler({
    loader: /[jt]sx$/.test(extname(path)) ? "tsx" : "ts",
    // Platform: with this on, Bun also drops bare values and calls marked pure.
    deadCodeElimination: false,
    ...macroControl,
  });
}

export function leavesNoRuntimeCode(root: string, path: string): boolean {
  if (!TYPESCRIPT_FILE.test(path)) return false;
  const read = readRootedText(root, path, SOURCE_BYTE_LIMIT);
  if (read.kind !== "read") return false;
  const code = tried(() => transpiler(path).transformSync(read.text));
  return code.kind === "ok" && /^(?:export \{\};)?\s*$/.test(code.value);
}

function importedSpecifiers(path: string, text: string): readonly string[] {
  const scanned = tried(() => transpiler(path).scanImports(text));
  if (scanned.kind === "ok") return scanned.value.map((found) => found.path);
  // Platform: Bun cannot list the imports of a file it cannot parse, so every
  // quoted text counts as one.
  return [...text.matchAll(/["'`]([^"'`\n]+)["'`]/g)].map(
    (found) => found[1] ?? "",
  );
}

function importedOutOfScopeFile(
  root: string,
  importer: string,
  specifier: string,
): string | undefined {
  const resolved = tried(() =>
    Bun.resolveSync(specifier, join(root, dirname(importer))),
  );
  if (resolved.kind === "failed")
    return STORY_SPECIFIER.test(specifier) ? specifier : undefined;
  const file = resolved.value.replace(/[?#].*$/, "");
  return isOutOfScopeFile(file)
    ? relative(root, file).replaceAll("\\", "/")
    : undefined;
}

export function outOfScopeImports(
  folder: string,
  paths: readonly string[],
): readonly OutOfScopeImport[] {
  if (!paths.some(isOutOfScopeFile)) return [];
  const root = realpathSync(folder);
  const importers = paths.filter(
    (path) =>
      IMPORTING_FILE.test(path) &&
      !isOutOfScopeFile(path) &&
      isRegularFile(root, path),
  );
  return importers.flatMap((importer) => {
    const read = readRootedText(root, importer, SOURCE_BYTE_LIMIT);
    if (read.kind === "missing") return [];
    if (read.kind === "refused")
      throw new Error(
        `${importer} cannot be read, so its imports are unknown: ${read.message}`,
      );
    return [...new Set(importedSpecifiers(importer, read.text))].flatMap(
      (specifier) => {
        const path = importedOutOfScopeFile(root, importer, specifier);
        return path === undefined ? [] : [{ importer, path }];
      },
    );
  });
}
