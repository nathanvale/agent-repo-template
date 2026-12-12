import { readChangesets } from "@changesets/read";
import { changedPathsIn, branchGit, zeroSeparated } from "./branch-changes.ts";
import { isGatedPath, listWorkspacePackages } from "./package-lister.ts";

const baseRef = process.env.BASE ?? "origin/main";
const root = process.cwd();
const git = branchGit({
  root,
  base: baseRef,
  rerun: "bun run check:changesets",
});
const changedPaths = changedPathsIn(git);

function readManifest(tree: string, path: string): unknown {
  const text = git("show", `${tree}:${path}`);
  try {
    return JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const where = tree === "" ? "the index" : tree;
    throw new Error(
      `${path} at ${where} is not valid JSON (${detail}). Repair: fix the JSON syntax in ${path}, then run bun run check:changesets again.`,
      { cause: error },
    );
  }
}

function packagesAt(tree: string, paths: readonly string[]): string[] {
  return paths.includes("package.json")
    ? listWorkspacePackages(readManifest(tree, "package.json"), paths, (path) =>
        readManifest(tree, path),
      )
    : ["."];
}

if (import.meta.main) {
  git("cat-file", "-e", `${baseRef}^{commit}`);
  const mergeBase = git("merge-base", baseRef, "HEAD").trim();
  const packages = [
    ...new Set([
      ...packagesAt(
        mergeBase,
        zeroSeparated(git("ls-tree", "-r", "-z", "--name-only", mergeBase)),
      ),
      ...packagesAt("", zeroSeparated(git("ls-files", "-z"))),
    ]),
  ];
  const gatedPaths = [
    ...new Set([
      ...changedPaths(mergeBase, "HEAD"),
      ...changedPaths("--cached", mergeBase),
      ...changedPaths(mergeBase),
    ]),
  ].filter((path) => isGatedPath(path, packages));
  const [firstGatedPath] = gatedPaths;

  if (
    firstGatedPath !== undefined &&
    (await readChangesets(root, baseRef)).length === 0
  ) {
    const untracked = zeroSeparated(
      git(
        "ls-files",
        "--others",
        "--exclude-standard",
        "-z",
        "--",
        ".changeset",
      ),
    ).filter((path) => path.endsWith(".md") && !path.endsWith("/README.md"));
    const named = untracked.join(" ");
    process.stderr.write(
      untracked.length > 0
        ? `This branch changes ${gatedPaths.length} gated path(s) (first: ${JSON.stringify(firstGatedPath)}) and its changeset ${named} is untracked, so git does not count it. Repair: run git add ${named}, then bun run check:changesets again.\n`
        : `This branch changes ${gatedPaths.length} gated path(s) (first: ${JSON.stringify(firstGatedPath)}) and adds no changeset. Repair: run bun run --bun changeset add, then git add .changeset. For a change with no consumer effect, run bun run --bun changeset add --empty instead.\n`,
    );
    process.exitCode = 1;
  }
}
