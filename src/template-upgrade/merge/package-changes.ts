import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Layout } from "../../shared/layout.ts";
import { lstatIfPresent } from "../git.ts";
import { compareCodeUnits, readTextIfFile } from "../worktree.ts";
import { type PackageChangesResult, readPackageChanges } from "./json-merge.ts";

const PACKAGES_FOLDER = "packages";
const PACKAGE_FILE = "package.json";

export interface PackageFilesBefore {
  readonly rootText: string | undefined;
  readonly workspaceTexts: ReadonlyMap<string, string | undefined>;
}

async function readWorkspacePackageTexts(
  worktree: string,
  layout: Layout,
  mergedJsonTexts: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, string | undefined>> {
  if (layout.kind === "one-package") return new Map();
  const packagesFolder = join(worktree, PACKAGES_FOLDER);
  if (!(await lstatIfPresent(packagesFolder))?.isDirectory()) return new Map();
  const entries = await readdir(packagesFolder, { withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${PACKAGES_FOLDER}/${entry.name}/${PACKAGE_FILE}`);
  return new Map(
    await Promise.all(
      paths.map(
        async (path) =>
          [
            path,
            mergedJsonTexts.get(path) ??
              (await readTextIfFile(join(worktree, path))),
          ] as const,
      ),
    ),
  );
}

export async function readPackageFilesBefore(
  worktree: string,
  layout: Layout,
): Promise<PackageFilesBefore> {
  return {
    rootText: await readTextIfFile(join(worktree, PACKAGE_FILE)),
    workspaceTexts: await readWorkspacePackageTexts(
      worktree,
      layout,
      new Map(),
    ),
  };
}

export async function readRepositoryPackageChanges(options: {
  readonly before: PackageFilesBefore;
  readonly afterRootText: string | undefined;
  readonly worktree: string;
  readonly layout: Layout;
  readonly mergedJsonTexts: ReadonlyMap<string, string>;
}): Promise<PackageChangesResult> {
  const { before, afterRootText, worktree, layout, mergedJsonTexts } = options;
  const after = await readWorkspacePackageTexts(
    worktree,
    layout,
    mergedJsonTexts,
  );
  const workspacePaths = [
    ...new Set([...before.workspaceTexts.keys(), ...after.keys()]),
  ].sort(compareCodeUnits);
  const results = [
    readPackageChanges(before.rootText, afterRootText),
    ...workspacePaths.map((path) => {
      const result = readPackageChanges(
        before.workspaceTexts.get(path),
        after.get(path),
      );
      return result.unavailableReason === undefined
        ? result
        : {
            ...result,
            unavailableReason: `${path}: ${result.unavailableReason}`,
          };
    }),
  ];
  const notices = results.flatMap((result) =>
    result.unavailableReason === undefined ? [] : [result.unavailableReason],
  );
  return Object.freeze({
    changes: Object.freeze(results.flatMap((result) => result.changes)),
    ...(notices.length === 0 ? {} : { unavailableReason: notices.join("; ") }),
  });
}
