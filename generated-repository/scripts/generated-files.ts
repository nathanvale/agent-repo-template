// Platform: mise. `mise lock` writes each npm or pypi tool's dependency lock
// under `.config/mise/locks/` beside `.config/mise.toml`, or under
// `.mise/locks/` beside a root `mise.toml`, and records a digest of each file.
export const generatedFolders: readonly string[] = [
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
