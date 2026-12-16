import { agentDocBlocks } from "../../scripts/check-standards-block.ts";
import type { Layout } from "./layout.ts";
import { REPOSITORY_RECIPE_COPIES, workspacePathOf } from "./recipe.ts";

const PACKAGE_FILE = "package.json";
const PACKAGES_FOLDER = "packages";
const PACKAGE_SETTINGS_FILES: ReadonlySet<string> = new Set([
  PACKAGE_FILE,
  "bunfig.toml",
  "turbo.json",
]);

function workspacePackageFile(
  relativePath: string,
  layout: Layout,
): string | undefined {
  if (layout.kind === "one-package") return undefined;
  const [folder, name, file, ...rest] = relativePath.split("/");
  return folder === PACKAGES_FOLDER && name !== "" && rest.length === 0
    ? file
    : undefined;
}

export function isRecipeCopyPath(
  relativePath: string,
  layout: Layout,
): boolean {
  return REPOSITORY_RECIPE_COPIES.some(
    (path) =>
      (layout.kind === "one-package"
        ? path
        : workspacePathOf(path, layout.frontDoorPackage)) === relativePath,
  );
}

export function isSharedPath(relativePath: string, layout: Layout): boolean {
  const packageFile = workspacePackageFile(relativePath, layout);
  if (packageFile !== undefined) return PACKAGE_SETTINGS_FILES.has(packageFile);
  return (
    (!relativePath.includes("/") &&
      (relativePath.endsWith(".json") || relativePath.endsWith(".toml"))) ||
    relativePath === ".changeset/config.json" ||
    relativePath === ".gitignore" ||
    relativePath.startsWith(".github/") ||
    relativePath === "AGENTS.md" ||
    agentDocBlocks.some(({ file }) => file === relativePath)
  );
}

export function isPackageJsonPath(
  relativePath: string,
  layout: Layout,
): boolean {
  return (
    relativePath === PACKAGE_FILE ||
    workspacePackageFile(relativePath, layout) === PACKAGE_FILE
  );
}
