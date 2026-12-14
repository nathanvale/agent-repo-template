import { join } from "node:path";
import type { Layout } from "../../shared/layout.ts";
import { isPackageJsonPath } from "../../shared/layout-paths.ts";
import { lstatIfPresent } from "../git.ts";

const BUN_LOCK_FILE = "bun.lock";
const MISE_TOML_FILE = "mise.toml";
const MISE_LOCK_FILE = "mise.lock";

export function isRegeneratedLockFile(relativePath: string): boolean {
  return relativePath === BUN_LOCK_FILE || relativePath === MISE_LOCK_FILE;
}

export async function generatedLockRows(options: {
  readonly allPaths: readonly string[];
  readonly targetFolder: string;
  readonly layout: Layout;
  readonly rowByPath: ReadonlyMap<
    string,
    { readonly path: string; readonly outcome: string }
  >;
}): Promise<
  readonly {
    readonly path: string;
    readonly ownerLabel: "generated";
    readonly outcome: "regenerate" | "untouched";
  }[]
> {
  const rows: {
    readonly path: string;
    readonly ownerLabel: "generated";
    readonly outcome: "regenerate" | "untouched";
  }[] = [];
  if (options.allPaths.includes(MISE_LOCK_FILE)) {
    const miseRow = options.rowByPath.get(MISE_TOML_FILE);
    const miseChanged =
      miseRow !== undefined &&
      miseRow.outcome !== "untouched" &&
      miseRow.outcome !== "already-applied";
    const lockMissing =
      (await lstatIfPresent(join(options.targetFolder, MISE_LOCK_FILE))) ===
      undefined;
    rows.push(
      Object.freeze({
        path: MISE_LOCK_FILE,
        ownerLabel: "generated",
        outcome: miseChanged || lockMissing ? "regenerate" : "untouched",
      }),
    );
  }
  if (options.allPaths.includes(BUN_LOCK_FILE)) {
    const packageChanged = [...options.rowByPath.values()].some(
      (row) =>
        isPackageJsonPath(row.path, options.layout) &&
        row.outcome !== "untouched" &&
        row.outcome !== "already-applied",
    );
    rows.push(
      Object.freeze({
        path: BUN_LOCK_FILE,
        ownerLabel: "generated",
        outcome: packageChanged ? "regenerate" : "untouched",
      }),
    );
  }
  return rows;
}
