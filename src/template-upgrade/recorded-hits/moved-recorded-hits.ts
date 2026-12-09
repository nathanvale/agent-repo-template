import { publicSurfaceFile } from "../../../scripts/surface-match.ts";
import { OLD_RECORDED_HITS_FILES } from "../../shared/recipe.ts";
import {
  deleteTreeEntry,
  entriesEqual,
  readTreeEntry,
  type TreeEntry,
  writeTreeEntry,
} from "../tree.ts";

export type MovedRecordedHitsResolution =
  | {
      readonly kind: "take";
      readonly reason: string;
    }
  | {
      readonly kind: "entries";
      readonly oldEntry: TreeEntry;
      readonly newEntry: TreeEntry;
      readonly oursEntry: TreeEntry;
    };

function takeMovedList(movedFrom: string): MovedRecordedHitsResolution {
  return {
    kind: "take",
    reason: `moved the repository's own list from ${movedFrom}`,
  };
}

function isDirectMovedListPath(relativePath: string): boolean {
  return relativePath !== publicSurfaceFile;
}

export async function moveOldRecordedHits(
  newPaths: readonly string[],
  targetFolder: string,
): Promise<ReadonlyMap<string, string>> {
  const moved = new Map<string, string>();
  for (const [current, oldPath] of OLD_RECORDED_HITS_FILES) {
    if (!newPaths.includes(current)) continue;
    const [oldEntry, currentEntry] = await Promise.all([
      readTreeEntry(targetFolder, oldPath),
      readTreeEntry(targetFolder, current),
    ]);
    if (oldEntry.kind !== "file" || currentEntry.kind !== "absent") continue;
    await writeTreeEntry(targetFolder, current, oldEntry);
    await deleteTreeEntry(targetFolder, oldPath);
    moved.set(current, oldPath);
  }
  return moved;
}

export async function resolveMovedRecordedHitsPath(options: {
  readonly relativePath: string;
  readonly oldFolder: string;
  readonly newFolder: string;
  readonly targetFolder: string;
  readonly movedRecordedHits: ReadonlyMap<string, string>;
}): Promise<MovedRecordedHitsResolution> {
  const { relativePath, oldFolder, newFolder, targetFolder } = options;
  const movedFrom = options.movedRecordedHits.get(relativePath);
  if (movedFrom !== undefined && isDirectMovedListPath(relativePath)) {
    return takeMovedList(movedFrom);
  }
  const [oldEntry, newEntry, oursEntry] = await Promise.all([
    readTreeEntry(oldFolder, movedFrom ?? relativePath),
    readTreeEntry(newFolder, relativePath),
    readTreeEntry(targetFolder, relativePath),
  ]);
  if (movedFrom !== undefined && entriesEqual(oldEntry, newEntry)) {
    return takeMovedList(movedFrom);
  }
  return { kind: "entries", oldEntry, newEntry, oursEntry };
}
