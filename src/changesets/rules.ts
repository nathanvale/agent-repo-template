import { posix } from "node:path";
import { kernelPinFile } from "../pin/pin.ts";
import { copiesOf, KERNEL_RECIPE } from "../shared/recipe.ts";

const gatedExactPaths = new Set<string>([
  kernelPinFile,
  "src/bootstrap/bootstrap.ts",
  "src/bootstrap/arguments.ts",
  "src/bootstrap/destination.ts",
  "src/pin/pin.ts",
  "src/shared/recipe.ts",
  "src/shared/token-substitution.ts",
  ...copiesOf(KERNEL_RECIPE).flatMap(({ from, only }) =>
    only === undefined ? [] : only.map((name) => posix.join(from, name)),
  ),
]);

const changesetFile = /^\.changeset\/(?:pre\/)?[^/]+\.md$/;

export function isGatedTemplatePath(path: string): boolean {
  return path.startsWith("generated-repository/") || gatedExactPaths.has(path);
}

export function isChangesetPath(path: string): boolean {
  return changesetFile.test(path);
}

export function changesetId(path: string): string {
  return path.slice(".changeset/".length).replace(/\.md$/, "");
}

export function nulSeparated(text: string): string[] {
  return text.split("\0").filter((path) => path !== "");
}
