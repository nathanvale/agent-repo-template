import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  readRepositoryGlossary,
  readStagedGlossary,
} from "./repository-glossary.ts";
import {
  type ContentPath,
  matchesSurface,
  type PublicSurface,
  publicSurfaceFile,
} from "./surface-match.ts";
import { stagedTexts } from "./staged-texts.ts";
import {
  isWorkspaceRepository,
  listWorkspacePackages,
} from "./package-lister.ts";
import {
  gitInNamesCheck,
  namesOnPaths,
  readRecordedHits,
  recordedHitsFile,
  stagedText,
  trackedFiles,
} from "./glossary.ts";

export { publicSurfaceFile };

export function recordedListSelection(
  selected: readonly string[] | undefined,
  known: readonly { readonly file: string; readonly movedFrom?: string }[],
): readonly string[] | undefined {
  if (selected === undefined) return undefined;
  const knownIds = new Set(
    known.flatMap(({ file, movedFrom }) =>
      movedFrom === undefined ? [file] : [file, movedFrom],
    ),
  );
  const unknown = selected.filter((id) => !knownIds.has(id));
  if (unknown.length > 0) {
    const listed = unknown.map((id) => `"${id}"`).join(", ");
    const valid = known.map(({ file }) => file).join(", ");
    throw new Error(
      `${publicSurfaceFile}: recordedLists names unknown list ${listed}. Repair: remove it or use a known recorded list (${valid}), then run bun run check:names --against <base> again.`,
    );
  }
  return selected;
}

function ownedPathKeys(rawOwned: unknown): readonly string[] {
  return typeof rawOwned === "object" &&
    rawOwned !== null &&
    !Array.isArray(rawOwned)
    ? Object.keys(rawOwned)
    : [];
}

type CodeSurface = Pick<
  PublicSurface,
  "exports" | "consumedExports" | "importers"
>;

const contentPathExample = '"wiki/**/*.md"';
const unprovableGlob = /[\\[\]{}!]/;
const anyGlob = /[*?[\]{}!\\]/;
const reservedFolders = new Set([
  "src",
  "scripts",
  "tests",
  "config",
  "docs",
  "packages",
  "recorded-hits",
]);
const codeExtensions = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
]);

function literalTail(segment: string): string {
  return (segment.split(anyGlob).at(-1) ?? "").toLowerCase();
}

const contentPathRules: readonly (readonly [
  (segments: readonly string[], pattern: string) => boolean,
  string,
])[] = [
  [
    (segments, pattern) =>
      unprovableGlob.test(pattern) ||
      segments.some((part) => part === "" || part === "." || part === ".."),
    `uses glob syntax the names check cannot prove free of code. Repair: write it with literal folder names and only the * and ? wildcards, with no empty, . or .. folder, such as ${contentPathExample}.`,
  ],
  [
    ([folder = "", ...rest]) =>
      rest.length === 0 ||
      anyGlob.test(folder) ||
      folder.startsWith(".") ||
      reservedFolders.has(folder.toLowerCase()),
    `does not start in a content folder, so it could match code, config or repository docs. Repair: start it with the literal name of the folder that holds the content, not src, scripts, tests, config, docs, packages, recorded-hits or a dot folder, such as ${contentPathExample}.`,
  ],
  [
    (segments) => {
      const tail = literalTail(segments.at(-1) ?? "");
      const extension = /\.([\p{L}\p{N}]+)$/u.exec(tail)?.[1];
      return extension === undefined || codeExtensions.has(extension);
    },
    `does not end in a literal non-code file extension, so it could match a .ts, .tsx, .js, .mjs or .cjs file. Repair: end it with the content's file extension, such as ${contentPathExample}.`,
  ],
];

function contentPathRefusal(pattern: string): string | undefined {
  const segments = pattern.split("/");
  return contentPathRules.find(([breaks]) => breaks(segments, pattern))?.[1];
}

function isContentPath(pattern: string): pattern is ContentPath {
  return contentPathRefusal(pattern) === undefined;
}

function couldShareFile(content: string, surface: string): boolean {
  if (surface.includes("!")) return true;
  const [contentFolder = ""] = content.split("/");
  const segments = surface.split("/");
  const [folder = ""] = segments;
  if (!anyGlob.test(folder) && folder.toLowerCase() !== contentFolder)
    return false;
  const tail = literalTail(segments.at(-1) ?? "");
  const contentTail = literalTail(content.split("/").at(-1) ?? "");
  return tail.endsWith(contentTail) || contentTail.endsWith(tail);
}

function contentPathOf(
  entry: unknown,
  index: number,
  code: CodeSurface,
): ContentPath {
  const where = `${publicSurfaceFile}: contentPaths[${index}]`;
  if (typeof entry !== "string" || entry.trim() === "")
    throw new Error(
      `${where} is not a non-empty string. Repair: write it as a glob pattern such as ${contentPathExample}, or remove it.`,
    );
  if (!isContentPath(entry))
    throw new Error(`${where} "${entry}" ${contentPathRefusal(entry) ?? ""}`);
  for (const field of ["exports", "consumedExports", "importers"] as const)
    for (const pattern of code[field])
      if (couldShareFile(entry.toLowerCase(), pattern))
        throw new Error(
          `${where} "${entry}" could match a file that the ${field} pattern "${pattern}" selects. Repair: narrow the content path or that pattern so no file can match both.`,
        );
  return entry;
}

function contentPathsOf(
  list: unknown,
  code: CodeSurface,
): readonly ContentPath[] {
  if (!Array.isArray(list))
    throw new Error(
      `${publicSurfaceFile}: "contentPaths" is not an array of glob patterns. Repair: write it as an array such as [${contentPathExample}], or remove it.`,
    );
  return list.map((entry: unknown, index) => contentPathOf(entry, index, code));
}

const approvalsShape = `{ "contentPaths": { "<content path>": "<ticket or pull request>" } }`;

function plainObject(value: unknown): ReadonlyMap<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? new Map(Object.entries(value))
    : undefined;
}

function approvalTexts(value: unknown): ReadonlyMap<string, unknown> {
  const approved = plainObject(plainObject(value)?.get("approved") ?? {});
  const byPattern = plainObject(approved?.get("contentPaths") ?? {});
  if (
    approved === undefined ||
    byPattern === undefined ||
    [...approved.keys()].some((key) => key !== "contentPaths")
  )
    throw new Error(
      `${publicSurfaceFile}: "approved" is not ${approvalsShape}. Repair: write each approval as a string under approved.contentPaths, keyed by its content path.`,
    );
  return byPattern;
}

function contentPathApprovals(value: unknown): ReadonlyMap<string, string> {
  const approvals = new Map<string, string>();
  for (const [pattern, text] of approvalTexts(value)) {
    if (typeof text !== "string")
      throw new Error(
        `${publicSurfaceFile}: approved.contentPaths "${pattern}" is not a string. Repair: write the approval as a string naming the ticket or pull request that agreed it.`,
      );
    if (text.trim() !== "") approvals.set(pattern, text.trim());
  }
  return approvals;
}

export const contentPathList = {
  file: publicSurfaceFile,
  gate: "the names check",
  repair:
    "name the content with glossary or plain words instead; a content path takes its approval in the top-level approved object, under contentPaths and keyed by the pattern",
  entries: (_file: string, text: string) => {
    const approvals = contentPathApprovals(JSON.parse(text));
    return (readPublicSurface(text).contentPaths ?? []).map((pattern) => ({
      identity: JSON.stringify(["contentPaths", pattern]),
      label: `a content path "${pattern}"`,
      size: 1,
      approved: approvals.get(pattern),
    }));
  },
};

export function readPublicSurface(text: string): PublicSurface {
  const value: unknown = JSON.parse(text);
  const fields = new Map<string, unknown>(
    typeof value === "object" && value !== null ? Object.entries(value) : [],
  );
  function patterns(key: string): string[] {
    const list: unknown = fields.get(key);
    if (
      !Array.isArray(list) ||
      !list.every(
        (item: unknown) => typeof item === "string" && item.trim() !== "",
      )
    )
      throw new Error(
        `${publicSurfaceFile} needs a "${key}" array of non-empty glob patterns. Repair: list the public surface's files.`,
      );
    return list as string[];
  }
  const ownedPaths = ownedPathKeys(fields.get("templateOwnedPaths"));
  const listedTemplatePaths = fields.has("templatePaths")
    ? patterns("templatePaths")
    : [];
  const combinedTemplatePaths =
    fields.has("templatePaths") || ownedPaths.length > 0
      ? [...new Set([...listedTemplatePaths, ...ownedPaths])].toSorted()
      : undefined;
  const code: CodeSurface = {
    exports: patterns("exports"),
    consumedExports: patterns("consumedExports"),
    importers: patterns("importers"),
  };
  return {
    ...code,
    ...(fields.has("templateDeclarations")
      ? { templateDeclarations: patterns("templateDeclarations") }
      : {}),
    ...(fields.has("recordedLists")
      ? { recordedLists: patterns("recordedLists") }
      : {}),
    ...(combinedTemplatePaths !== undefined
      ? { templatePaths: combinedTemplatePaths }
      : {}),
    ...(fields.has("contentPaths")
      ? { contentPaths: contentPathsOf(fields.get("contentPaths"), code) }
      : {}),
  };
}

function readOptionalFile(
  root: string,
  path: string,
  staged: boolean,
): string | undefined {
  const present = staged
    ? gitInNamesCheck(root, ["cat-file", "-e", `:${path}`]).exitCode === 0
    : existsSync(join(root, path));
  if (!present) return undefined;
  return staged
    ? stagedText(root, path)
    : readFileSync(join(root, path), "utf8");
}

const templateNamedFiles = ["AGENTS.md"];

function foldersAbove(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, end) => parts.slice(0, end + 1).join("/"));
}

function withoutContentNames(
  paths: readonly string[],
  contentPaths: readonly ContentPath[],
): string[] {
  if (contentPaths.length === 0) return [...paths];
  const folders = new Set(paths.flatMap(foldersAbove));
  const content = new Set<string>();
  const holdsContent = new Set<string>();
  const holdsOther = new Set<string>();
  for (const path of paths) {
    if (folders.has(path)) continue;
    const isContent = matchesSurface(path, contentPaths);
    if (isContent) content.add(path);
    for (const folder of foldersAbove(path))
      (isContent ? holdsContent : holdsOther).add(folder);
  }
  return paths.filter(
    (path) =>
      !content.has(path) && !(holdsContent.has(path) && !holdsOther.has(path)),
  );
}

export function repositoryNamePaths(
  root: string,
  staged: boolean,
  paths: readonly string[],
): string[] {
  const text = readOptionalFile(root, publicSurfaceFile, staged);
  if (text === undefined) return [...paths];
  const surface = readPublicSurface(text);
  const copies = new Set(
    namesOnPaths([...templateNamedFiles, ...(surface.templatePaths ?? [])]),
  );
  return withoutContentNames(paths, surface.contentPaths ?? []).filter(
    (path) => !copies.has(path),
  );
}

function readJsonManifest(
  root: string,
  path: string,
  staged: boolean,
): unknown {
  const text = readOptionalFile(root, path, staged);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${path} is not valid JSON (${detail}). Repair: fix the JSON syntax in ${path} and run the check again.`,
      { cause: error },
    );
  }
}

export function repositoryWorkspacePackages(
  root: string,
  staged: boolean,
  tracked?: readonly string[],
): string[] {
  const files =
    tracked ??
    (existsSync(join(root, ".git")) ? trackedFiles(root, staged) : []);
  return listWorkspacePackages(
    readJsonManifest(root, "package.json", staged),
    files,
    (manifestPath) => readJsonManifest(root, manifestPath, staged),
  );
}

const sourceExtension = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;
const testSourceExtension = /\.test\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;

function isPackageRootSource(pkg: string, path: string): boolean {
  const prefix = `${pkg}/`;
  if (!path.startsWith(prefix)) return false;
  const entry = path.slice(prefix.length);
  return (
    !entry.includes("/") &&
    sourceExtension.test(entry) &&
    !testSourceExtension.test(entry)
  );
}

function uncoveredSourceProblem(
  location: string,
  example: string,
  files?: readonly string[],
): string {
  const detail = files === undefined ? "" : ` (${files.join(", ")})`;
  return `${location} is a Workspace package's source that the public surface does not cover${detail}, so the symbol gate judges none of its names. Repair: add it to the public surface, for example "${example}" under "exports" in ${publicSurfaceFile}.`;
}

function packageSurfaceProblems(
  pkg: string,
  tracked: readonly string[],
  covered: readonly string[],
): string[] {
  const problems: string[] = [];
  const srcPaths = tracked.filter((path) => path.startsWith(`${pkg}/src/`));
  if (
    srcPaths.length > 0 &&
    !srcPaths.some((path) => matchesSurface(path, covered))
  ) {
    problems.push(uncoveredSourceProblem(`${pkg}/src`, `${pkg}/src/**/*.ts`));
  }
  const uncoveredRootPaths = tracked.filter(
    (path) => isPackageRootSource(pkg, path) && !matchesSurface(path, covered),
  );
  if (uncoveredRootPaths.length > 0) {
    problems.push(
      uncoveredSourceProblem(pkg, `${pkg}/*.ts`, uncoveredRootPaths),
    );
  }
  return problems;
}

export function workspacePackageProblems(
  root: string,
  staged: boolean,
): string[] {
  if (!existsSync(join(root, ".git"))) return [];
  const surfaceText = readOptionalFile(root, publicSurfaceFile, staged);
  if (surfaceText === undefined) return [];
  const { exports, consumedExports } = readPublicSurface(surfaceText);
  const covered = [...exports, ...consumedExports];
  const tracked = trackedFiles(root, staged);
  const packages = repositoryWorkspacePackages(root, staged, tracked);
  if (!isWorkspaceRepository(packages)) return [];
  return packages.flatMap((pkg) =>
    packageSurfaceProblems(pkg, tracked, covered),
  );
}

export function surfaceTexts(root: string, staged: boolean) {
  const textOf = (path: string) =>
    staged ? stagedText(root, path) : readFileSync(join(root, path), "utf8");
  const surface = readPublicSurface(textOf(publicSurfaceFile));
  const patterns = [
    ...surface.exports,
    ...surface.consumedExports,
    ...surface.importers,
  ];
  const indexed = new Set<string>();
  const texts = staged
    ? stagedTexts(root, (path) => {
        indexed.add(path);
        return matchesSurface(path, patterns);
      })
    : new Map<string, string>();
  if (!staged) {
    for (const pattern of patterns) {
      const paths = [
        ...new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true }),
      ];
      for (const path of paths) texts.set(path, textOf(path));
    }
  }
  for (const pattern of patterns)
    if (![...texts.keys()].some((path) => matchesSurface(path, [pattern])))
      throw new Error(
        `${publicSurfaceFile}: "${pattern}" matches no file. Repair: restore its source files or update the public surface.`,
      );
  const exists = staged
    ? (path: string) => indexed.has(path)
    : (path: string) =>
        existsSync(join(root, path)) && statSync(join(root, path)).isFile();
  return { surface, texts, exists, textOf };
}

export async function publicNameProblems(
  root: string,
  staged: boolean,
  paths?: readonly string[],
  stale: boolean = false,
): Promise<string[]> {
  if (
    paths !== undefined &&
    !paths.some((path) => /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/.test(path))
  )
    return [];
  const {
    surface,
    texts,
    exists,
    textOf: surfaceText,
  } = surfaceTexts(root, staged);
  if (texts.size === 0 && !stale) return [];
  const { publicDeclarations, declarationProblems, followReexports } =
    await import("./public-declarations.ts");
  followReexports(root, texts, surface, exists, surfaceText);
  const declarations = publicDeclarations(root, texts, surface).filter(
    (declaration) => paths === undefined || paths.includes(declaration.path),
  );
  const textOf = (path: string) =>
    staged ? stagedText(root, path) : readFileSync(join(root, path), "utf8");
  return declarationProblems(
    declarations,
    staged ? readStagedGlossary(root) : readRepositoryGlossary(root),
    readRecordedHits(textOf(recordedHitsFile)),
    stale,
  );
}
