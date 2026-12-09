import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readKernelPin } from "../../../src/pin/pin.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";

const bootstrapModules = [
  "src/bootstrap/bootstrap.ts",
  "src/bootstrap/arguments.ts",
  "src/bootstrap/destination.ts",
  "src/recipe.ts",
  "src/token-substitution.ts",
];

const relativeImportSpecifier =
  /(?:\bfrom\s+|\bimport\s*\(\s*)["']\.\.?\/[^"']+["']/g;

function sourceOf(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

function kernelFoldersNamedIn(paths: readonly string[]): string[] {
  const kernelFolders = [
    "src/kernel",
    "config/kernel",
    "src/addons",
    "kernel/",
    "addons/",
    readKernelPin(ROOT).repository,
  ];
  return paths.flatMap((path) => {
    const source = sourceOf(path).replace(relativeImportSpecifier, "");
    return kernelFolders
      .filter((folder) => source.includes(folder))
      .map((folder) => `${path} names ${folder}`);
  });
}

describe("Bootstrap holds no kernel path", () => {
  test("no module of Bootstrap names a folder the kernel repository uses today, from a list kept here by hand", () => {
    expect(kernelFoldersNamedIn(bootstrapModules)).toEqual([]);
  });

  test("the control: the same scan finds the kernel paths the kernel reader holds", () => {
    expect(kernelFoldersNamedIn(["src/kernel/kernel.ts"])).toEqual([
      "src/kernel/kernel.ts names config/kernel",
      "src/kernel/kernel.ts names kernel/",
    ]);
  });
});

describe("the kernel row starts no program of its own", () => {
  test("no module of Bootstrap but bootstrap.ts starts a process, and bootstrap.ts starts only git, for Template provenance", () => {
    const starts = /\bBun\s*\.\s*(?:spawnSync|spawn|\$)|child_process/g;
    const started = Object.fromEntries(
      bootstrapModules.map((path) => [
        path,
        sourceOf(path).match(starts) ?? [],
      ]),
    );
    expect(started).toEqual({
      "src/bootstrap/bootstrap.ts": ["Bun.spawnSync"],
      "src/bootstrap/arguments.ts": [],
      "src/bootstrap/destination.ts": [],
      "src/recipe.ts": [],
      "src/token-substitution.ts": [],
    });
    expect(sourceOf("src/bootstrap/bootstrap.ts")).toContain(
      'Bun.spawnSync(["git", "-C", TEMPLATE_ROOT, ...args], {',
    );
  });
});
