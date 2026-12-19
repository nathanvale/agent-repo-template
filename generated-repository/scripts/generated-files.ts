// Platform: mise. `mise lock` writes each npm or pypi tool's dependency lock
// under `.config/mise/locks/` beside `.config/mise.toml`, or under
// `.mise/locks/` beside a root `mise.toml`, and records a digest of each file.
const generatedFolders: readonly string[] = [
  ".config/mise/locks",
  ".mise/locks",
];

const generatedFileNames = new Set(["bun.lock"]);

function atOrInsideFolder(path: string, folder: string): boolean {
  return (
    path === folder ||
    path.endsWith(`/${folder}`) ||
    path.startsWith(`${folder}/`) ||
    path.includes(`/${folder}/`)
  );
}

export function isGeneratedPath(path: string): boolean {
  return (
    generatedFileNames.has(path.slice(path.lastIndexOf("/") + 1)) ||
    generatedFolders.some((folder) => atOrInsideFolder(path, folder))
  );
}

function foldersAbove(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(1).map((_, end) => parts.slice(0, end + 1).join("/"));
}

export function generatedNames(paths: readonly string[]): Set<string> {
  const folders = new Set(paths.flatMap(foldersAbove));
  const files = paths.filter((path) => !folders.has(path));
  const held = new Set(
    files.filter((path) => !isGeneratedPath(path)).flatMap(foldersAbove),
  );
  return new Set([
    ...paths.filter(isGeneratedPath),
    ...files
      .filter(isGeneratedPath)
      .flatMap(foldersAbove)
      .filter((folder) => !held.has(folder)),
  ]);
}
