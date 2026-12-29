import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { join, relative, sep } from "node:path";

// Platform: Bun's isolated install gives each workspace package its own node_modules, whose links to
// other workspace packages must reach the staged files, so each entry is linked, never the folder.
export function linkInstalledPackages(
  root: string,
  tree: string,
  folder: string,
): void {
  if (lstatSync(join(tree, folder), { throwIfNoEntry: false })) return;
  mkdirSync(join(tree, folder), { recursive: true });
  for (const name of readdirSync(join(root, folder))) {
    const entry = join(folder, name);
    if (name.startsWith("@")) {
      linkInstalledPackages(root, tree, entry);
      continue;
    }
    if (!existsSync(join(root, entry))) continue;
    const target = realpathSync(join(root, entry));
    const inside = relative(realpathSync(root), target);
    const parts = inside.split(sep);
    const staged = parts[0] !== ".." && !parts.includes("node_modules");
    symlinkSync(staged ? join(tree, inside) : target, join(tree, entry));
  }
}
