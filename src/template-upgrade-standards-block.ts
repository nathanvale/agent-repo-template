import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { markedBlockOf, replaceMarkedBlock } from "../scripts/marked-block.ts";
import { STANDARDS_BLOCK, STANDARDS_FILE } from "./recipe.ts";
import { decodeUtf8Strict } from "./template-upgrade-git.ts";
import type { TreeEntry } from "./template-upgrade-tree.ts";

function blockOf(entry: TreeEntry): string | undefined {
  if (entry.kind !== "file") return undefined;
  try {
    return markedBlockOf(
      decodeUtf8Strict(entry.bytes, STANDARDS_FILE),
      STANDARDS_BLOCK,
    );
  } catch {
    return undefined;
  }
}

export async function mergeStandardsBlock(
  targetFolder: string,
  relativePath: string,
  newEntry: TreeEntry,
  oursEntry: TreeEntry,
): Promise<"merge" | "already-applied" | undefined> {
  if (relativePath !== STANDARDS_FILE) return undefined;
  const next = blockOf(newEntry);
  const current = blockOf(oursEntry);
  if (next === undefined || current === undefined || oursEntry.kind !== "file")
    return undefined;
  if (next === current) return "already-applied";
  await writeFile(
    join(targetFolder, relativePath),
    replaceMarkedBlock(
      decodeUtf8Strict(oursEntry.bytes, STANDARDS_FILE),
      STANDARDS_BLOCK,
      next,
    ),
  );
  return "merge";
}
