import {
  chmod,
  mkdir,
  readdir,
  readlink,
  realpath,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { lstatIfPresent } from "./template-upgrade-git.ts";
import {
  assertNoSymlinkAncestors,
  readPlainFileBytes,
} from "./template-upgrade-worktree.ts";

export type TreeEntry =
  | { readonly kind: "absent" }
  | { readonly kind: "symlink"; readonly target: string }
  | { readonly kind: "file"; readonly bytes: Uint8Array; readonly mode: number }
  | { readonly kind: "other" };

export async function listTreePaths(
  root: string,
  prefix = "",
): Promise<string[]> {
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    if (entry.name === ".git") {
      continue;
    }
    const relativePath = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      paths.push(...(await listTreePaths(root, relativePath)));
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      paths.push(relativePath);
    }
  }
  return paths;
}

export async function readTreeEntry(
  root: string,
  relativePath: string,
): Promise<TreeEntry> {
  await assertNoSymlinkAncestors(root, relativePath);
  const fullPath = join(root, relativePath);
  const stats = await lstatIfPresent(fullPath);
  if (stats === undefined) {
    return { kind: "absent" };
  }
  if (stats.isSymbolicLink()) {
    return { kind: "symlink", target: await readlink(fullPath) };
  }
  if (stats.isFile()) {
    return {
      kind: "file",
      bytes: await readPlainFileBytes(fullPath),
      mode: Number(stats.mode) & 0o777,
    };
  }
  return { kind: "other" };
}

export function entriesEqual(left: TreeEntry, right: TreeEntry): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "absent") {
    return true;
  }
  if (left.kind === "symlink" && right.kind === "symlink") {
    return left.target === right.target;
  }
  if (left.kind === "file" && right.kind === "file") {
    return Buffer.compare(left.bytes, right.bytes) === 0;
  }
  return false;
}

async function removeEntryIfPresent(fullPath: string): Promise<void> {
  const stats = await lstatIfPresent(fullPath);
  if (stats === undefined) {
    return;
  }
  if (stats.isDirectory()) {
    await rm(fullPath, { force: true, recursive: true });
    return;
  }
  await unlink(fullPath);
}

export async function writeTreeEntry(
  targetFolder: string,
  relativePath: string,
  entry: Extract<TreeEntry, { readonly kind: "file" | "symlink" }>,
): Promise<void> {
  await assertNoSymlinkAncestors(targetFolder, relativePath);
  const destinationPath = join(targetFolder, relativePath);
  await mkdir(dirname(destinationPath), { recursive: true });
  await removeEntryIfPresent(destinationPath);
  if (entry.kind === "symlink") {
    await symlink(entry.target, destinationPath);
    return;
  }
  await writeFile(destinationPath, entry.bytes);
  if ((entry.mode & 0o111) !== 0) {
    await chmod(destinationPath, entry.mode);
  }
}

export async function deleteTreeEntry(
  targetFolder: string,
  relativePath: string,
): Promise<void> {
  await assertNoSymlinkAncestors(targetFolder, relativePath);
  const root = await realpath(targetFolder);
  const fullPath = join(root, relativePath);
  await removeEntryIfPresent(fullPath);
  let parent = dirname(fullPath);
  while (parent !== root && parent.startsWith(`${root}${sep}`)) {
    try {
      await rmdir(parent);
    } catch (error) {
      const code: unknown = Reflect.get(Object(error), "code");
      if (code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST") {
        break;
      }
      throw error;
    }
    parent = dirname(parent);
  }
}
