import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { languageServerPinMatches } from "../../../src/bootstrap/agents-routes.ts";
import { checkoutRoot } from "../../../src/shared/programs.ts";

const ROOT = join(import.meta.dir, "../../..");

type ModulePath = {
  readonly module: string;
  readonly written: string;
  readonly resolved: string;
};

function isImportMeta(node: ts.Node, name: string): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.MetaProperty &&
    node.name.text === name
  );
}

function callNamed(node: ts.Node, name: string): ts.CallExpression | undefined {
  return ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === name
    ? node
    : undefined;
}

function namesModuleFolder(node: ts.Node): boolean {
  if (isImportMeta(node, "dir") || isImportMeta(node, "dirname")) return true;
  const toPath = callNamed(node, "dirname")?.arguments[0];
  const url =
    toPath === undefined ? undefined : callNamed(toPath, "fileURLToPath");
  return (
    url?.arguments[0] !== undefined && isImportMeta(url.arguments[0], "url")
  );
}

function literalTail(args: readonly ts.Expression[]): string[] | undefined {
  const texts = args.map((arg) =>
    ts.isStringLiteralLike(arg) ? arg.text : undefined,
  );
  return texts.every((text) => text !== undefined) ? texts : undefined;
}

function joinedPath(node: ts.Node, file: string): ModulePath | undefined {
  const call = callNamed(node, "join") ?? callNamed(node, "resolve");
  const [folder, ...rest] = call?.arguments ?? [];
  if (folder === undefined || !namesModuleFolder(folder)) return undefined;
  const tail = literalTail(rest);
  if (tail === undefined || tail.length === 0) return undefined;
  return {
    module: relative(ROOT, file),
    written: tail.join("/"),
    resolved: resolve(dirname(file), ...tail),
  };
}

function urlPath(node: ts.Node, file: string): ModulePath | undefined {
  if (
    !ts.isNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== "URL"
  ) {
    return undefined;
  }
  const [written, base] = node.arguments ?? [];
  if (written === undefined || !ts.isStringLiteralLike(written)) {
    return undefined;
  }
  if (base === undefined || !isImportMeta(base, "url")) return undefined;
  return {
    module: relative(ROOT, file),
    written: written.text,
    resolved: resolve(
      fileURLToPath(new URL(written.text, pathToFileURL(file))),
    ),
  };
}

function modulePaths(file: string): ModulePath[] {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: ModulePath[] = [];
  const visit = (node: ts.Node): void => {
    const path = joinedPath(node, file) ?? urlPath(node, file);
    if (path !== undefined) found.push(path);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const sourceModules = [
  ...new Bun.Glob("src/**/*.ts").scanSync({ cwd: ROOT, absolute: true }),
].sort();
const paths = sourceModules.flatMap(modulePaths);

function parentsOnly(written: string): boolean {
  return written
    .split("/")
    .filter((segment) => segment.length > 0)
    .every((segment) => segment === "..");
}

test("the module path finder reads every src form a module uses to name its own folder", () => {
  expect(paths).toContainEqual({
    module: "src/cli.ts",
    written: "..",
    resolved: ROOT,
  });
  expect(paths).toContainEqual({
    module: "src/shared/programs.ts",
    written: "../..",
    resolved: ROOT,
  });
  expect(paths).toContainEqual({
    module: "src/bootstrap/bootstrap.ts",
    written: "../..",
    resolved: ROOT,
  });
  expect(paths).toContainEqual({
    module: "src/template-upgrade/template-upgrade.ts",
    written: "../..",
    resolved: ROOT,
  });
});

test("every src path built from a module's own folder exists, and a parent-only path reaches the checkout root", () => {
  const wrong = paths.filter(
    ({ written, resolved }) =>
      !existsSync(resolved) || (parentsOnly(written) && resolved !== ROOT),
  );
  expect(wrong).toEqual([]);
});

test("module-relative default roots reach the repository root", () => {
  expect(checkoutRoot).toBe(ROOT);
  expect(existsSync(join(checkoutRoot, "package.json"))).toBe(true);
  expect(existsSync(join(checkoutRoot, ".git"))).toBe(true);
  expect(languageServerPinMatches()).toBe(languageServerPinMatches(ROOT));
});
