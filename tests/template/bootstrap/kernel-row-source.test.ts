import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readKernelPin } from "../../../src/pin/pin.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";

const bootstrapModules = [
  "src/bootstrap/bootstrap.ts",
  "src/bootstrap/arguments.ts",
  "src/bootstrap/destination.ts",
  "src/shared/recipe.ts",
  "src/shared/token-substitution.ts",
];

const transpiler = new Bun.Transpiler({ loader: "ts" });
const quotedSpecifier = /(\bfrom\s*|\bimport\s*\(\s*)(["'])(\.\.?\/[^"']+)\2/g;

function withoutRelativeImports(source: string): string {
  const imported = new Set(
    transpiler
      .scanImports(source)
      .map((entry) => entry.path)
      .filter((path) => path.startsWith("./") || path.startsWith("../")),
  );
  return source.replace(
    quotedSpecifier,
    (whole: string, lead: string, _quote: string, path: string) =>
      imported.has(path) ? lead : whole,
  );
}

function sourceOf(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

function kernelFoldersIn(path: string, text: string): string[] {
  const kernelFolders = [
    "src/kernel",
    "config/kernel",
    "src/addons",
    "kernel/",
    "addons/",
    readKernelPin(ROOT).repository,
  ];
  const source = withoutRelativeImports(text);
  return kernelFolders
    .filter((folder) => source.includes(folder))
    .map((folder) => `${path} names ${folder}`);
}

function kernelFoldersNamedIn(paths: readonly string[]): string[] {
  return paths.flatMap((path) => kernelFoldersIn(path, sourceOf(path)));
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

  test("the control: the scan ignores only relative import specifiers, not the same text in a comment or a plain string", () => {
    const cases: [string, string[]][] = [
      ['import { b } from "../kernel/b.ts";\nb();', []],
      ['const c = await import("../kernel/c.ts");', []],
      ['// from "../kernel/d.ts"', ["module.ts names kernel/"]],
      ['const e = "../kernel/e";', ["module.ts names kernel/"]],
    ];
    expect(cases.map(([text]) => kernelFoldersIn("module.ts", text))).toEqual(
      cases.map(([, named]) => named),
    );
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
      "src/shared/recipe.ts": [],
      "src/shared/token-substitution.ts": [],
    });
    expect(sourceOf("src/bootstrap/bootstrap.ts")).toContain(
      'Bun.spawnSync(["git", "-C", TEMPLATE_ROOT, ...args], {',
    );
  });
});
