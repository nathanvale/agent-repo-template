import { expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { root } from "../../support/template-lint.ts";

type KernelLint = (options: {
  readonly rootDir: string;
  readonly srcDir: string;
  readonly testDirs: readonly string[];
  readonly addons: readonly string[] | "all";
  readonly plugin: unknown;
}) => readonly unknown[];

function keysOf(value: unknown): string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

function kernelLintOf(entry: string, module: unknown): KernelLint {
  const exported: unknown = Reflect.get(Object(module), "kernelLint");
  if (typeof exported !== "function")
    throw new Error(`${entry} exports no kernelLint function.`);
  return (options) => {
    const config: unknown = Reflect.apply(exported, undefined, [options]);
    if (!Array.isArray(config))
      throw new Error(`${entry} kernelLint returned no config list.`);
    const blocks: readonly unknown[] = config;
    return blocks;
  };
}

const folder = ownedFolders();
const lintEntry = Bun.resolveSync("agent-cli-kernel/lint", root);
const kernelPackage = join(dirname(lintEntry), "../../..");
const kernelLint = kernelLintOf(lintEntry, await import(lintEntry));
const rulesModule: unknown = await import(
  Bun.resolveSync("agent-cli-kernel/lint-rules", root)
);
const kernelRules: unknown = Reflect.get(Object(rulesModule), "default");
const declaration: unknown = JSON.parse(
  readFileSync(join(dirname(lintEntry), "kernel-declaration.json"), "utf8"),
);
const declaredAddons = keysOf(Reflect.get(Object(declaration), "addons"));
const addonLists: readonly (readonly string[] | "all")[] = [
  ...declaredAddons.map((name) => [name]),
  "all",
];

function configText(
  rootDir: string,
  addons: readonly string[] | "all",
): string {
  return JSON.stringify(
    kernelLint({
      rootDir,
      srcDir: "src",
      testDirs: ["tests"],
      addons,
      plugin: kernelRules,
    }),
    (key: string, value: unknown): unknown => {
      if (typeof value === "function") return "[function]";
      return key === "plugins" ? keysOf(value) : value;
    },
  );
}

function listsThatChangeTheConfig(rootDir: string): string[] {
  const none = configText(rootDir, []);
  return addonLists
    .filter((addons) => configText(rootDir, addons) !== none)
    .map((addons) => JSON.stringify(addons));
}

test("the kernel at the Pin declares add-ons to select", () => {
  expect(declaredAddons.length).toBeGreaterThan(0);
});

test("in a repository whose src folder holds no kernel source, no add-on selection changes the kernelLint config at the Pin", () => {
  const repository = folder("kernel-lint-addons-");
  mkdirSync(join(repository, "src"), { recursive: true });
  expect(
    listsThatChangeTheConfig(repository),
    'kernelLint at the Pin now changes a generated repository\'s lint by its add-on selection, but every generated eslint.config.mjs passes addons: []. The ESLint add-on seam question reopens. Repair: decide whether generated repositories get a package.json setting for their add-on selection, and ask compass, which kept addons: ["state", "programs"] by hand, to adopt it.',
  ).toEqual([]);
});

test("in the kernel's own source, each add-on selection changes the kernelLint config (positive control)", () => {
  expect(listsThatChangeTheConfig(join(kernelPackage, "kernel"))).toEqual(
    addonLists.map((addons) => JSON.stringify(addons)),
  );
});
