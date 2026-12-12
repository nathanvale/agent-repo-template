import { readChangesets } from "@changesets/read";
import { branchChanges, zeroSeparated } from "./branch-changes.ts";
import { isGatedPath, listWorkspacePackages } from "./package-lister.ts";

const baseRef = process.env.BASE ?? "origin/main";
const root = process.cwd();

function readManifest(
  git: (...args: readonly string[]) => string,
  tree: string,
  path: string,
): unknown {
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

function packagesAt(
  git: (...args: readonly string[]) => string,
  tree: string,
  paths: readonly string[],
): string[] {
  return paths.includes("package.json")
    ? listWorkspacePackages(
        readManifest(git, tree, "package.json"),
        paths,
        (path) => readManifest(git, tree, path),
      )
    : ["."];
}

if (import.meta.main) {
  const { mergeBase, changedPaths, git } = branchChanges({
    root,
    base: baseRef,
    rerun: "bun run check:changesets",
  });
  const packages = [
    ...new Set([
      ...packagesAt(
        git,
        mergeBase,
        zeroSeparated(git("ls-tree", "-r", "-z", "--name-only", mergeBase)),
      ),
      ...packagesAt(git, "", zeroSeparated(git("ls-files", "-z"))),
    ]),
  ];
  const gatedPaths = changedPaths.filter((path) => isGatedPath(path, packages));
  const [firstGatedPath] = gatedPaths;

  if (
    firstGatedPath !== undefined &&
    (await readChangesets(root, baseRef)).length === 0
  ) {
    process.stderr.write(
      `This branch changes ${gatedPaths.length} gated path(s) (first: ${JSON.stringify(firstGatedPath)}) and adds no changeset. Repair: run bun run --bun changeset add, then git add .changeset. For a change with no consumer effect, run bun run --bun changeset add --empty instead.\n`,
    );
    process.exitCode = 1;
  }
}
