import { join } from "node:path";
import { addedFallowIgnorePatterns } from "./template-upgrade/gates/fallow-ignore.ts";
import { readTextIfFile } from "./template-upgrade-worktree.ts";

export async function readAddedFallowIgnorePatterns(
  oldFolder: string,
  newFolder: string,
): Promise<readonly string[]> {
  return addedFallowIgnorePatterns(
    await readTextIfFile(join(oldFolder, ".fallowrc.json")),
    await readTextIfFile(join(newFolder, ".fallowrc.json")),
  );
}
